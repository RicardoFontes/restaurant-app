// Reads each person's shared Google Maps list and stores the places in Supabase.
// Runs on GitHub Actions. Usage:
//   node read-list.mjs            update every list that is due
//   node read-list.mjs --force    update every list now
//   node read-list.mjs --test URL read one list and print it (no database needed)
import { chromium } from "playwright";
import { lookupPrice } from "./prices.mjs";
import { parseList, placeKey, coordsFromUrl, placesFromGetlist, tagsFromNote } from "./parse.mjs";

const args = process.argv.slice(2);
const TEST_URL = args[0] === "--test" ? args[1] : null;
const FORCE = args.includes("--force");
const DETAILS_MAX_AGE_DAYS = 30;
const DUE_AFTER_HOURS = 20;
const RUN_BUDGET_MS = 9 * 60e3;   // stop reading details after this, and continue in a new run
const startedAt = Date.now();
const PLACES_KEY = process.env.GOOGLE_PLACES_KEY || "";
const PRICE_RECHECK_DAYS = 180;
// Google gives 1,000 free price lookups a month (Text Search Enterprise). Stay well below it:
const PRICE_PER_MONTH = 900, PRICE_PER_DAY = 150;
let priceCallsLeft = null;         // set from the database on the first list that needs prices

const sleep = ms => new Promise(r => setTimeout(r, ms));
const log = (...a) => console.log(new Date().toISOString(), ...a);

async function openBrowser() {
  const browser = await chromium.launch({ args: ["--lang=en-US"] });
  const context = await browser.newContext({ locale: "en-US", viewport: { width: 1280, height: 900 } });
  return { browser, page: await context.newPage() };
}

async function passConsent(page) {
  if (!/consent\.google/.test(page.url())) return;
  log("Google cookie page shown; declining optional cookies");
  const btn = page.getByRole("button", { name: /Reject all|Rejeitar tudo/i }).first();
  await btn.click({ timeout: 15000 });
  await page.waitForURL(u => !/consent\.google/.test(String(u)), { timeout: 30000 });
}

async function panelText(page) {
  return page.evaluate(() => {
    const main = document.querySelector('[role="main"]') || document.body;
    return main.innerText || "";
  });
}

// The scrollable box that holds the list (the tallest scrolling element in the side panel).
async function listBox(page, scrollTo) {
  return page.evaluate(to => {
    const els = [...document.querySelectorAll('[role="main"] *')].filter(e => {
      const s = getComputedStyle(e);
      return /(auto|scroll)/.test(s.overflowY) && e.scrollHeight > e.clientHeight + 40;
    });
    const best = els.sort((a, b) => b.scrollHeight - a.scrollHeight)[0];
    if (!best) return null;
    if (to === "top") best.scrollTop = 0;
    if (to === "bottom") {
      best.scrollTop = best.scrollHeight;
      const kids = best.querySelectorAll("button, a, [jsaction]");
      kids[kids.length - 1]?.scrollIntoView({ block: "end" });
    }
    const r = best.getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
  }, scrollTo);
}

// Scroll the list panel until every place has loaded. Google may drop places that scrolled
// out of view from the page, so places are collected as they appear.
async function loadWholeList(page, total, seen = new Map()) {
  const add = () => parseList(page._lastText).places.forEach(p => { if (!seen.has(p.name)) seen.set(p.name, p); });
  let last = -1, stable = 0;
  const maxRounds = Math.min(800, 80 + (total || 100));
  for (let i = 0; i < maxRounds && stable < 12; i++) {
    page._lastText = await panelText(page); add();
    const n = seen.size;
    if (total && n >= total) break;
    if (n === last) stable++; else { stable = 0; last = n; }
    if (i % 20 === 0) log(`  loading list: ${n} of ${total ?? "?"}`);
    const box = await listBox(page, stable > 2 ? "bottom" : null);
    if (box) {
      await page.mouse.move(box.x, box.y);
      if (stable > 3) { await page.mouse.wheel(0, -600); await sleep(400); }
      await page.mouse.wheel(0, 1500);
    }
    await sleep(stable > 3 ? 1800 : 900);
  }
  return [...seen.values()];
}

async function openList(page, url) {
  // Google sends the whole list as data; keep it (it has every place, even ones without a rating)
  const lists = [];
  const onResp = async r => {
    if (!/\/maps\/preview\/entitylist\/getlist/.test(r.url())) return;
    try { lists.push(placesFromGetlist(await r.text())); } catch (e) { log("  could not read list data: " + e.message); }
  };
  page.on("response", onResp);
  try {
    await page.goto(url, { waitUntil: "domcontentloaded", timeout: 60000 });
    await passConsent(page);
    if (!/[?&]hl=en/.test(page.url())) {
      const u = new URL(page.url()); u.searchParams.set("hl", "en");
      await page.goto(u.toString(), { waitUntil: "domcontentloaded", timeout: 60000 });
      await passConsent(page);
    }
    await waitForList(page);
    const parsed = parseList(await panelText(page));
    const data = lists.sort((x, y) => y.places.length - x.places.length)[0];
    const textOk = !parsed.total || parsed.places.length >= parsed.total;
    if (!data?.places.length || (!textOk && data.places.length < (parsed.total || 0))) {
      // no usable list data: scroll the list and read its text
      if (!textOk) parsed.places = await loadWholeList(page, parsed.total, new Map(parsed.places.map(p => [p.name, p])));
      if (data) log(`  list data had ${data.places.length} places`);
    }
    if (data?.places.length) {
      // list data is complete; add rating and type from the list text where shown
      const byName = new Map(parsed.places.map(p => [p.name, p]));
      parsed.places = data.places.map(d => {
        const t = byName.get(d.name) || {};
        return { name: d.name, type: t.type ?? null, rating: t.rating ?? null, reviews: t.reviews ?? null, price: t.price ?? null,
          note: d.note, tags: tagsFromNote(d.note), lat: d.lat, lng: d.lng, cid: d.cid };
      });
      parsed.listName = parsed.listName || data.listName;
      parsed.total = Math.max(parsed.total || 0, data.places.length);
    }
    return parsed;
  } finally {
    page.off("response", onResp);
  }
}

// Find a place in the list by scrolling down from the top, and click it.
async function clickInList(page, name) {
  const main = page.locator('[role="main"]').first();
  await waitForList(page);
  await listBox(page, "top");
  await sleep(500);
  let misses = 0;
  for (let i = 0; i < 300; i++) {
    for (const el of await main.getByText(name, { exact: true }).all()) {
      if (await el.isVisible().catch(() => false)) {
        await el.scrollIntoViewIfNeeded({ timeout: 5000 }).catch(() => {});
        await el.click({ timeout: 10000 });
        return;
      }
    }
    const box = await listBox(page, null).catch(() => null);
    if (!box) { if (++misses > 20) break; await sleep(500); continue; } // list still drawing
    await page.mouse.move(box.x, box.y);
    await page.mouse.wheel(0, 1200);
    await sleep(700);
  }
  throw new Error("place not found in the list");
}

// Open a place's own page (by its Google id, or by clicking it in the list) and read
// phone, website, address, rating, type and coordinates.
async function readDetails(page, p) {
  if (p.cid) {
    await page.goto(`https://www.google.com/maps?cid=${p.cid}&hl=en`, { waitUntil: "domcontentloaded", timeout: 60000 });
    await passConsent(page);
    await page.waitForFunction(() => [...document.querySelectorAll("h1")].some(h => h.innerText.trim()), null, { timeout: 25000 });
  } else {
    await clickInList(page, p.name);
    await page.waitForFunction(n => [...document.querySelectorAll("h1")].some(h => h.innerText.trim() === n), p.name, { timeout: 20000 });
  }
  await page.waitForSelector('button[data-item-id="address"]', { timeout: 6000 }).catch(() => {});
  await sleep(800);
  const d = await page.evaluate(() => {
    const label = (sel, prefix) => {
      const el = document.querySelector(sel);
      const a = el?.getAttribute("aria-label") || "";
      return a.startsWith(prefix) ? a.slice(prefix.length).trim() : null;
    };
    const site = document.querySelector('a[data-item-id="authority"]') || document.querySelector('a[aria-label^="Website:"]');
    const rev = [...document.querySelectorAll('[aria-label]')].map(e => e.getAttribute("aria-label")).find(a => /^[\d.,\s]+ reviews?$/i.test(a || ""));
    const stars = [...document.querySelectorAll('[aria-label]')].map(e => e.getAttribute("aria-label")).find(a => /^\d[.,]\d stars?\b/i.test(a || ""));
    const cat = document.querySelector('button[jsaction*="category"]');
    // price: "€10–20" (per person) or "€€" shown next to the rating
    const priceAria = [...document.querySelectorAll('[aria-label]')].map(e => e.getAttribute("aria-label")).filter(a => /price/i.test(a || ""));
    const head = (document.querySelector('[role="main"]')?.innerText || "").split("\n").slice(0, 40).map(s => s.trim());
    const priceText = head.map(l => l.replace(/^·\s*/, "")).find(l => /^[€$£]\s?\d+\s?[–-]\s?\d+$|^[€$£]\s?\d+\+$|^[€$£]{1,4}$/.test(l));
    const fromAria = priceAria.map(a => (a.match(/[€$£]\s?\d+\s?[–-]\s?\d+|[€$£]\s?\d+\+|[€$£]{1,4}/) || [])[0]).find(Boolean);
    return {
      price: priceText || fromAria || null,
      rating: stars ? parseFloat(stars.replace(",", ".")) : null,
      type: cat?.innerText.trim() || null,
      reviews: rev ? parseInt(rev.replace(/[^\d]/g, ""), 10) : null,
      address: label('button[data-item-id="address"]', "Address:"),
      phone: label('button[data-item-id^="phone"]', "Phone:"),
      website: site?.href || null,
    };
  });
  const { lat, lng } = coordsFromUrl(page.url());
  for (const k of ["rating", "type", "reviews", "price"]) if (d[k] == null) delete d[k];
  return p.lat != null ? d : { ...d, lat, lng };
}

async function waitForList(page) {
  for (let i = 0; i < 45; i++) {
    if (parseList(await panelText(page)).places.length) return;
    await sleep(1000);
  }
}

// Go back from a place's details to the list. Uses the panel's Back button (keeps the
// list and its scroll position); falls back to reopening the list.
async function backToList(page, listUrl, total) {
  const back = page.locator('button[aria-label="Back"]').first();
  if (await back.isVisible().catch(() => false)) {
    await back.click({ timeout: 5000 }).catch(() => {});
    for (let i = 0; i < 10; i++) {
      if (parseList(await panelText(page)).places.length) return;
      await sleep(500);
    }
  }
  await page.goto(listUrl, { waitUntil: "domcontentloaded", timeout: 60000 });
  await passConsent(page);
  await waitForList(page);
}

// Reads the list, then phone/website/address for places that need them.
// onList(parsed) is called as soon as the list is read; onDetails(place) after each place's
// details, so progress is saved even if the run is cut short. Stops at `deadline`.
async function readOne(page, url, needDetails, { onList, onDetails, deadline = Infinity } = {}) {
  const parsed = await openList(page, url);
  const listUrl = page.url();
  // a list can hold two places with the same name (e.g. two branches): give repeats their own key
  const used = new Set();
  for (const p of parsed.places) {
    let k = placeKey(p.name);
    if (used.has(k)) k = `${k}-${(p.cid || String(used.size)).slice(-6)}`;
    while (used.has(k)) k += "-2";
    used.add(k); p.key = k;
  }
  log(`List "${parsed.listName}": ${parsed.places.length} of ${parsed.total ?? "?"} places read`);
  if (onList) await onList(parsed);
  const todo = parsed.places.filter(needDetails);
  let done = 0;
  for (const p of todo) {
    if (Date.now() > deadline) { log(`  time is up; ${todo.length - done} places left for the next run`); parsed.detailsLeft = todo.length - done; break; }
    let ok = false;
    try {
      const d = await readDetails(page, p);
      ok = true;
      Object.assign(p, d);
      log(`  details: ${p.name}`);
    } catch (e) {
      log(`  could not read details for ${p.name}: ${e.message.split("\n")[0]}`);
    }
    // set also on failure (dated so it is retried in a day), so one bad place doesn't block the rest
    p.details_at = new Date(Date.now() - (ok ? 0 : (DETAILS_MAX_AGE_DAYS - 1) * 864e5)).toISOString();
    done++;
    if (onDetails) await onDetails(p);
    if (!todo.slice(done).every(x => x.cid)) await backToList(page, listUrl, parsed.total);
  }
  return parsed;
}

// Price ranges from Google Places, for places never checked (or not checked for months).
async function fillPrices(db, userId) {
  const since = new Date(Date.now() - PRICE_RECHECK_DAYS * 864e5).toISOString();
  const { data: rows, error } = await db.from("places").select("place_key, name, lat, lng, price_checked_at")
    .eq("user_id", userId).not("lat", "is", null).or(`price_checked_at.is.null,price_checked_at.lt.${since}`);
  if (error) { log(`  prices skipped: ${error.message}`); return; }
  if (!rows.length) return;
  if (priceCallsLeft == null) {
    // every lookup stamps price_checked_at, so the stamps count this month's and today's lookups
    const now = new Date();
    const month = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)).toISOString();
    const day = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())).toISOString();
    const count = async since => (await db.from("places").select("place_key", { count: "exact", head: true }).gte("price_checked_at", since)).count;
    const m = await count(month), d = await count(day);
    if (m == null || d == null) { log("  prices skipped: could not count this month's lookups"); priceCallsLeft = 0; return; }
    priceCallsLeft = Math.max(0, Math.min(PRICE_PER_MONTH - m, PRICE_PER_DAY - d));
    log(`  prices: ${m} lookups this month, ${d} today; up to ${priceCallsLeft} now`);
  }
  let found = 0, done = 0;
  for (const r of rows) {
    if (priceCallsLeft <= 0 || Date.now() > startedAt + RUN_BUDGET_MS + 60e3) { log(`  prices: ${rows.length - done} left for the next run`); break; }
    priceCallsLeft--;
    try {
      const pr = await lookupPrice(PLACES_KEY, r);
      const upd = { price_level: pr.price_level, price_min: pr.price_min, price_max: pr.price_max, price_currency: pr.price_currency, price_checked_at: new Date().toISOString() };
      if (pr.price) upd.price = pr.price;
      const { error: e } = await db.from("places").update(upd).eq("user_id", userId).eq("place_key", r.place_key);
      if (e) { log(`  prices: could not save (${e.message})`); return; }
      if (pr.price_level != null || pr.price) found++;
    } catch (e) {
      log(`  prices stopped: ${e.message}`);
      // daily limit reached (429) or a key/billing problem: stop quietly, the next day's update continues
      if (e.status && e.status < 500) { priceCallsLeft = 0; log("  prices: stopped for today"); return; }
    }
    done++;
  }
  log(`  prices: checked ${done}, found a price for ${found}`);
}

async function main() {
  const { browser, page } = await openBrowser();
  try {
    if (TEST_URL && args.includes("--dump")) {
      // debugging: show the data Google sends for the list
      page.on("response", async r => {
        const u = r.url();
        if (!/entitylist|getlist|listentities|\/maps\/preview\//.test(u)) return;
        const body = await r.text().catch(() => "");
        console.log("==== RESPONSE " + u.slice(0, 300) + "\n" + body.slice(0, 8000));
      });
      await page.goto(TEST_URL, { waitUntil: "domcontentloaded", timeout: 60000 });
      await passConsent(page);
      await waitForList(page);
      await sleep(3000);
      const html = await page.content();
      console.log("==== feature ids in page:", (html.match(/0x[0-9a-f]{6,}:0x[0-9a-f]{6,}/g) || []).slice(0, 20));
      return;
    }
    if (TEST_URL && TEST_URL.startsWith("place:")) {
      // debugging: read one place found by search, e.g. "place:Cervejaria Ramiro Lisboa"
      const q = encodeURIComponent(TEST_URL.slice(6));
      const p = { name: TEST_URL.slice(6), cid: null, lat: null };
      await page.goto(`https://www.google.com/maps/search/${q}?hl=en`, { waitUntil: "domcontentloaded", timeout: 60000 });
      await passConsent(page);
      await page.waitForFunction(() => [...document.querySelectorAll("h1")].some(h => h.innerText.trim()), null, { timeout: 25000 }).catch(() => {});
      await sleep(3000);
      const html = await page.content();
      console.log("H1:", await page.evaluate(() => [...document.querySelectorAll("h1")].map(h => h.innerText).join(" | ")));
      console.log("EURO in html:", (html.match(/.{0,80}(?:\\u20ac|€).{0,40}/g) || []).slice(0, 15));
      console.log("PANEL:", (await panelText(page)).slice(0, 1500));
      return;
    }
    if (TEST_URL) {
      const parsed = await readOne(page, TEST_URL, () => true);
      console.log(JSON.stringify(parsed, null, 2));
      if (!parsed.places.length) {
        console.log("---- list panel text ----\n" + (await panelText(page)).slice(0, 4000));
        console.log("---- body text ----\n" + (await page.evaluate(() => document.body.innerText)).slice(0, 4000));
        await page.screenshot({ path: "test-failure.png" }); process.exitCode = 1;
      }
      return;
    }
    const { createClient } = await import("@supabase/supabase-js");
    const db = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false } });
    const { data: lists, error } = await db.from("lists").select("*");
    if (error) throw error;
    const now = Date.now();
    for (const l of lists) {
      const synced = Math.max(l.synced_at ? Date.parse(l.synced_at) : 0, l.attempted_at ? Date.parse(l.attempted_at) : 0);
      const requested = l.refresh_requested_at ? Date.parse(l.refresh_requested_at) : 0;
      const due = FORCE || !synced || requested > synced || now - synced > DUE_AFTER_HOURS * 3600e3;
      if (!due) continue;
      log(`Updating list for user ${l.user_id.slice(0, 8)}…`);
      try {
        const { data: old } = await db.from("places").select("place_key, details_at, phone, website, address, lat, lng, type, rating, reviews, price, maps_url").eq("user_id", l.user_id);
        const prev = new Map((old || []).map(r => [r.place_key, r]));
        const fresh = r => r?.details_at && r.address && now - Date.parse(r.details_at) < DETAILS_MAX_AGE_DAYS * 864e5;
        let stamp = null, complete = false;
        const rowFor = (p, i) => {
          const key = p.key, o = prev.get(key) || {};
          return {
            user_id: l.user_id, place_key: key, name: p.name, type: p.type ?? o.type ?? null, rating: p.rating ?? o.rating ?? null, reviews: p.reviews ?? o.reviews ?? null,
            price: p.price ?? o.price ?? null, maps_url: p.cid ? `https://www.google.com/maps?cid=${p.cid}` : o.maps_url ?? null, google_note: p.note, google_tags: p.tags, position: i, last_seen: stamp,
            phone: p.details_at ? p.phone ?? null : o.phone ?? null, website: p.details_at ? p.website ?? null : o.website ?? null,
            address: p.details_at ? p.address ?? null : o.address ?? null, lat: p.lat ?? o.lat ?? null, lng: p.lng ?? o.lng ?? null,
            details_at: p.details_at ?? o.details_at ?? null,
          };
        };
        const parsed = await readOne(page, l.list_url, p => !fresh(prev.get(p.key)), {
          deadline: startedAt + RUN_BUDGET_MS,
          // save the list right away so the app shows it within a minute
          onList: async parsed => {
            if (!parsed.places.length) throw new Error("No places could be read from the list. Check that the link is a shared list.");
            stamp = new Date().toISOString();
            const rows = parsed.places.map(rowFor);
            const { error: e1 } = await db.from("places").upsert(rows, { onConflict: "user_id,place_key" });
            if (e1) throw e1;
            complete = !parsed.total || parsed.places.length >= parsed.total;
            if (complete) await db.from("places").delete().eq("user_id", l.user_id).lt("last_seen", stamp);
            await db.from("lists").update({
              synced_at: stamp, attempted_at: stamp, list_name: parsed.listName, total: parsed.total,
              status: complete ? "ok" : `partial: read ${parsed.places.length} of ${parsed.total}`,
            }).eq("user_id", l.user_id);
            log(`  saved ${rows.length} places`);
          },
          // then fill in phone, website and address place by place
          onDetails: async p => {
            const { error: e2 } = await db.from("places").update({
              phone: p.phone ?? null, website: p.website ?? null, address: p.address ?? null,
              lat: p.lat ?? null, lng: p.lng ?? null, details_at: p.details_at,
              ...(p.type ? { type: p.type } : {}), ...(p.rating != null ? { rating: p.rating } : {}), ...(p.reviews != null ? { reviews: p.reviews } : {}),
            }).eq("user_id", l.user_id).eq("place_key", p.key);
            if (e2) log(`  could not save details for ${p.name}: ${e2.message}`);
          },
        });
        if (PLACES_KEY) await fillPrices(db, l.user_id);
        // more details left: ask for another run (the database trigger starts it)
        if (parsed.detailsLeft) {
          await db.from("lists").update({ refresh_requested_at: new Date(Date.now() + 1000).toISOString() }).eq("user_id", l.user_id);
          log(`  asked for another run to finish ${parsed.detailsLeft} places`);
        }
        log(`  done`);
      } catch (e) {
        log(`  failed: ${e.message}`);
        await db.from("lists").update({ status: `error: ${String(e.message).slice(0, 300)}`, attempted_at: new Date().toISOString() }).eq("user_id", l.user_id);
        await page.screenshot({ path: `failure-${l.user_id.slice(0, 8)}.png` }).catch(() => {});
        process.exitCode = 1;
      }
    }
  } finally {
    await browser.close();
  }
}

main().catch(e => { console.error(e); process.exit(1); });
