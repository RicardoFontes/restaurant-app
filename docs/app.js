(() => {
  const $ = s => document.querySelector(s);
  const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
  const splitTags = s => String(s || "").split(/[,#;]/).map(t => t.trim().toLowerCase()).filter(Boolean);
  const cfg = window.APP_CONFIG || {};
  const sb = window.supabase.createClient(cfg.SUPABASE_URL, cfg.SUPABASE_ANON_KEY);

  let me = null, list = null, places = [], extras = {};
  let editing = null, query = "", minRating = null, maxPrice = null;
  let here = null, radiusKm = 5;   // "near me": the device's position and the chosen radius
  try { const r = parseInt(localStorage.getItem("radiusKm"), 10); if (r >= 1 && r <= 50) radiusKm = r; } catch {}
  const sel = { Type: new Set(), Tags: new Set(), Price: new Set(), Visited: new Set() };

  function show(view){ ["loginView","setupView","mainView"].forEach(v => $("#"+v).hidden = v !== view); }

  // ---------- auth ----------
  $("#loginForm").addEventListener("submit", async e => {
    e.preventDefault();
    const btn = e.target.querySelector("button"); btn.disabled = true; $("#loginMsg").textContent = "";
    const { error } = await sb.auth.signInWithPassword({ email: $("#email").value.trim(), password: $("#password").value });
    btn.disabled = false;
    if (error) $("#loginMsg").textContent = /invalid/i.test(error.message) ? "Wrong email or password." : "Couldn't sign in. Check your connection and try again.";
  });
  document.querySelectorAll("[data-signout]").forEach(b => b.addEventListener("click", () => sb.auth.signOut()));
  let booted = false;
  sb.auth.onAuthStateChange((_ev, session) => {
    const id = session?.user?.id || null;
    if (!booted || id !== (me?.id || null)) { booted = true; me = session?.user || null; setTimeout(boot, 0); }
  });

  // ---------- setup ----------
  $("#setupForm").addEventListener("submit", async e => {
    e.preventDefault();
    const url = $("#listUrl").value.trim();
    if (!/^https:\/\/(maps\.app\.goo\.gl\/|(www\.)?google\.[a-z.]+\/maps\/)/.test(url)) { $("#setupMsg").textContent = "That doesn't look like a Google Maps link. Copy it from the list's Share button."; return; }
    const btn = e.target.querySelector("button.primary"); btn.disabled = true;
    const now = new Date().toISOString();
    const { error } = await sb.from("lists").upsert({ user_id: me.id, list_url: url, refresh_requested_at: now, status: null });
    btn.disabled = false;
    if (error) { $("#setupMsg").textContent = "Couldn't save the link. Try again."; return; }
    await boot();
  });
  $("#changeList").addEventListener("click", () => { $("#listUrl").value = list?.list_url || ""; $("#setupMsg").textContent = ""; show("setupView"); });

  // ---------- data ----------
  async function boot(){
    if (!me) { show("loginView"); return; }
    const { data } = await sb.from("lists").select("*").eq("user_id", me.id).maybeSingle();
    list = data;
    if (!list) { show("setupView"); return; }
    show("mainView");
    await loadPlaces();
    if (pending()) schedulePoll(); else autoUpdate();
  }
  async function loadPlaces(){
    const [p, x, l] = await Promise.all([
      sb.from("places").select("*").eq("user_id", me.id).order("position"),
      sb.from("extras").select("*").eq("user_id", me.id),
      sb.from("lists").select("*").eq("user_id", me.id).maybeSingle(),
    ]);
    if (p.error || x.error) { setStatus("Couldn't load your restaurants. Reload to try again.", true); return; }
    places = p.data || []; extras = Object.fromEntries((x.data || []).map(r => [r.place_key, r])); list = l.data || list;
    showStatus(); render();
  }

  function ago(t){ const m = Math.round((Date.now()-Date.parse(t))/60000); if (m<1) return "just now"; if (m<60) return m+" min ago"; const h=Math.round(m/60); if (h<48) return h+" h ago"; return Math.round(h/24)+" days ago"; }
  function setStatus(text, warn){ const s = $("#status"); s.textContent = text; s.classList.toggle("warn", !!warn); }
  // an update was requested and hasn't finished yet (given up on after 10 minutes)
  function pending(){
    const req = Date.parse(list?.refresh_requested_at || 0) || 0;
    return req > (Date.parse(list?.attempted_at || 0) || 0) && Date.now() - req < 10 * 60e3;
  }
  function showStatus(){
    if (pending()) return setStatus(places.length ? "Checking Google Maps for new places… (about 1–2 minutes)" : "Reading your list from Google Maps… (about 1–2 minutes)");
    if (list?.status?.startsWith("error")) return setStatus("The last update didn't work: " + list.status.replace(/^error:\s*/,"") , true);
    if (list?.status?.startsWith("partial")) return setStatus(`Only part of the list was read (${list.status.replace(/^partial:\s*/,"")}).`, true);
    setStatus(list?.synced_at ? `${places.length} places · updated ${ago(list.synced_at)}` : "");
  }
  async function requestUpdate(){
    const now = new Date().toISOString();
    const { error } = await sb.from("lists").update({ refresh_requested_at: now }).eq("user_id", me.id);
    if (error) { setStatus("Couldn't request an update. Try again.", true); return false; }
    list.refresh_requested_at = now; showStatus(); schedulePoll(); return true;
  }
  $("#refresh").addEventListener("click", async e => { e.target.disabled = true; await requestUpdate(); e.target.disabled = false; });

  // When the app is opened or you switch back to it, check Google Maps for new places
  // (at most every 2 minutes).
  async function autoUpdate(){
    if (!me || !list || document.visibilityState !== "visible" || pending()) return;
    const last = Math.max(Date.parse(list.attempted_at || 0) || 0, Date.parse(list.refresh_requested_at || 0) || 0);
    if (Date.now() - last > 2 * 60e3) await requestUpdate();
  }
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") { autoUpdate(); if (me && list) loadPlaces(); } });

  // while an update is running, look for the result every 10 seconds
  let pollTimer = null;
  function schedulePoll(){
    clearTimeout(pollTimer);
    pollTimer = setTimeout(async () => {
      if (!me || !list) return;
      if (!editing) await loadPlaces();
      if (pending()) schedulePoll(); else showStatus();
    }, 10000);
  }
  setInterval(() => { if (me && list && !pending()) showStatus(); }, 60000);

  // ---------- merge + filters ----------
  function merged(){
    return places.map(g => {
      const x = extras[g.place_key] || {};
      return {
        key: g.place_key, name: g.name, type: g.type || "", price: g.price || "", level: g.price_level != null ? Number(g.price_level) : null, position: g.position ?? 0,
        rating: g.rating != null ? Number(g.rating) : null, reviews: g.reviews || 0,
        gnote: (g.google_note || "").replace(/#[^#,]+,?/g, "").trim(),
        tags: [...new Set([...(g.google_tags || []), ...(x.tags || [])].map(t => t.toLowerCase()))],
        notes: x.notes || "", phone: x.phone || g.phone || "", website: x.website || g.website || "",
        address: g.address || "", lat: g.lat, lng: g.lng, visited: !!x.visited, g, x,
        dist: here && g.lat != null && g.lng != null ? kmBetween(here, { lat: g.lat, lng: g.lng }) : null,
      };
    });
  }
  function kmBetween(a, b){
    const R = 6371, rad = d => d * Math.PI / 180;
    const dLat = rad(b.lat - a.lat), dLng = rad(b.lng - a.lng);
    const h = Math.sin(dLat/2)**2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng/2)**2;
    return 2 * R * Math.asin(Math.sqrt(h));
  }
  const fmtKm = d => d < 1 ? `${Math.round(d*1000/10)*10} m` : `${d < 10 ? d.toFixed(1) : Math.round(d)} km`;
  const valuesOf = (p,k) => k==="Type" ? [p.type] : k==="Tags" ? p.tags : k==="Price" ? [p.price] : k==="Visited" ? [p.visited ? "Visited" : "Not yet"] : [];
  function matches(p, skip){
    if (query){
      const hay = [p.name,p.type,p.price,p.gnote,p.notes,p.phone,p.address,p.tags.join(" ")].join(" ").toLowerCase();
      if (!query.split(/\s+/).every(w => hay.includes(w))) return false;
    }
    for (const k in sel){ if (k===skip || !sel[k].size) continue; if (!valuesOf(p,k).some(v => v && sel[k].has(v))) return false; }
    if (skip!=="Rating" && minRating!=null && !(p.rating >= minRating)) return false;
    if (skip!=="Price" && maxPrice!=null && !(p.level != null && p.level <= maxPrice)) return false;
    if (here && !(p.dist != null && p.dist <= radiusKm)) return false;
    return true;
  }

  function renderFilters(all){
    const box = $("#filters"); box.innerHTML = "";
    const labels = { Type:"Type of place", Tags:"Tags", Price:"Price", Visited:"Visited" };
    for (const k of ["Type","Tags","Visited"]){
      const counts = new Map();
      all.filter(p => matches(p,k)).forEach(p => valuesOf(p,k).forEach(v => v && counts.set(v,(counts.get(v)||0)+1)));
      sel[k].forEach(v => counts.has(v) || counts.set(v,0));
      if (!counts.size || (k==="Visited" && !all.some(p => p.visited))) continue;
      const g = document.createElement("div"); g.className = "fgroup";
      g.innerHTML = `<h3>${labels[k]}</h3><div class="chips"></div>`;
      const alpha = k==="Type" || k==="Tags";
      const fold = t => String(t).normalize("NFKD").replace(/[\u0300-\u036f]/g,"").toLowerCase();
      const fq = alpha ? fold($("#fq")?.value.trim() || "") : "";
      const shown = [...counts.entries()].filter(([v]) => !fq || sel[k].has(v) || fold(v).includes(fq))
        .sort((a,b) => alpha ? fold(a[0]).localeCompare(fold(b[0])) : b[1]-a[1] || a[0].localeCompare(b[0]));
      if (!shown.length) g.querySelector(".chips").outerHTML = `<p class="fnone">No ${k==="Type" ? "types" : "tags"} match</p>`;
      shown.forEach(([v,n]) => {
        const b = document.createElement("button"); b.className = "chip"; b.type = "button";
        const on = sel[k].has(v); b.setAttribute("aria-pressed", on);
        b.innerHTML = `${esc(v)}<span class="n">${n}</span>`;
        b.addEventListener("click", () => { on ? sel[k].delete(v) : sel[k].add(v); render(); });
        g.querySelector(".chips").appendChild(b);
      });
      box.appendChild(g);
    }
    const rs = all.map(p => p.rating).filter(Boolean);
    if (rs.length > 1){
      const lo = Math.floor(Math.min(...rs)*2)/2, hi = Math.ceil(Math.max(...rs)*2)/2;
      if (hi > lo){
        const cur = minRating ?? lo;
        const g = document.createElement("div"); g.className = "fgroup";
        g.innerHTML = `<h3>Minimum rating</h3><div class="range"><input type="range" id="minRating" min="${lo}" max="${hi}" step="0.1" value="${cur}" aria-label="Minimum rating"><span>${cur.toFixed(1)}+</span></div>`;
        const inp = g.querySelector("input"), out = g.querySelector("span");
        inp.addEventListener("input", () => { const v = parseFloat(inp.value); minRating = v<=lo ? null : v; out.textContent = v.toFixed(1)+"+"; renderList(all); });
        inp.addEventListener("change", render);
        box.appendChild(g);
      }
    }
    // price: slider from € to €€€€ (from Google Places)
    if (all.some(p => p.level != null)){
      const lv = n => n >= 4 ? "Any price" : "Up to " + "€".repeat(Math.max(1, n));
      const cur = maxPrice ?? 4;
      const g = document.createElement("div"); g.className = "fgroup";
      g.innerHTML = `<h3>Price</h3><div class="range"><input type="range" id="maxPrice" min="1" max="4" step="1" value="${cur}" aria-label="Maximum price"><span>${lv(cur)}</span></div>` +
        `<p class="fnone" id="priceNote"${maxPrice==null ? " hidden" : ""}>Places without a price on Google are hidden.</p>`;
      const inp = g.querySelector("input"), out = g.querySelector("span");
      inp.addEventListener("input", () => { const v = parseInt(inp.value, 10); maxPrice = v >= 4 ? null : v; out.textContent = lv(v); g.querySelector("#priceNote").hidden = maxPrice==null; renderList(all); });
      inp.addEventListener("change", render);
      box.appendChild(g);
    }
  }

  function placeHtml(p){
    const maps = isFinite(p.lat) && p.lat != null
      ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(p.name)}%20${p.lat},${p.lng}`
      : `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(p.address ? p.name+", "+p.address : p.name)}`;
    const site = /^https:\/\//i.test(p.website) ? p.website : (/^[\w-]+(\.[\w-]+)+(\/\S*)?$/.test(p.website) ? "https://"+p.website : "");
    const sub = [esc(p.type), p.rating ? `<span class="star">★</span> ${p.rating.toFixed(1)}${p.reviews ? ` (${p.reviews.toLocaleString()})` : ""}` : "", esc(p.price), p.dist != null ? `<span class="dist">${fmtKm(p.dist)}</span>` : ""].filter(Boolean).join(" · ");
    let h = `<article class="place">
      <div><h2>${esc(p.name)}${p.visited ? '<span class="visited">Visited</span>' : ""}</h2><div class="sub">${sub}</div></div>`;
    if (p.tags.length) h += `<div class="meta">${p.tags.map(t => `<span class="tag">${esc(t)}</span>`).join("")}</div>`;
    if (p.address) h += `<p class="addr">${esc(p.address)}</p>`;
    if (p.notes) h += `<p class="notes">${esc(p.notes)}</p>`;
    if (p.gnote) h += `<p class="gnote">Note in Google Maps: ${esc(p.gnote)}</p>`;
    h += `<div class="acts">
      ${p.phone ? `<a class="act" href="tel:${esc(p.phone.replace(/[^\d+]/g,""))}" aria-label="Call ${esc(p.name)}, ${esc(p.phone)}"><span class="ic">☎</span>Call</a>` : ""}
      <a class="act" href="${maps}" target="_blank" rel="noopener"><span class="ic">➤</span>Directions</a>
      ${site ? `<a class="act" href="${esc(site)}" target="_blank" rel="noopener"><span class="ic">🌐</span>Website</a>` : ""}
      <button class="act primary" data-edit="${esc(p.key)}" type="button"><span class="ic">✎</span>${p.notes || p.x.tags?.length || p.visited ? "Edit" : "Add info"}</button>
    </div>`;
    if (editing === p.key){
      const x = p.x, g = p.g;
      h += `<form class="edit" data-form="${esc(p.key)}">
        <div class="edit-head full"><h2>${esc(p.name)}</h2><button type="button" class="iconbtn" data-cancel aria-label="Close">✕</button></div>
        <label class="check full"><input type="checkbox" id="f-visited" ${x.visited ? "checked" : ""}> I've been here</label>
        <label class="full">Your tags (separate with commas)<input type="text" id="f-tags" value="${esc((x.tags||[]).join(", "))}" placeholder="date night, outdoor, good for groups" autocomplete="off" autocapitalize="none"></label>
        <label class="full">Notes<textarea id="f-notes" placeholder="What to order, who you went with…">${esc(x.notes||"")}</textarea></label>
        <label>Phone<input type="tel" id="f-phone" value="${esc(x.phone||"")}" placeholder="${esc(g.phone ? "Google: "+g.phone : "")}" autocomplete="off"></label>
        <label>Website<input type="url" id="f-website" value="${esc(x.website||"")}" placeholder="${esc(g.website ? "Google: "+g.website.replace(/^https?:\/\/(www\.)?/,"") : "https://…")}" autocomplete="off" autocapitalize="none"></label>
        <p class="hint full">Leave phone or website empty to use Google's. What you type here takes priority.</p>
        <div class="formbar"><button type="button" data-cancel>Cancel</button><button class="primary" type="submit">Save</button><span class="msg full" id="f-msg"></span></div>
      </form>`;
    }
    return h + `</article>`;
  }

  function renderList(all){
    const el = $("#list");
    const rows = all.filter(p => matches(p));
    lastRows = rows;
    if (view === "map") drawMap(rows);
    const sk = $("#sort").value;
    rows.sort(sk==="rating" ? (a,b) => (b.rating||0)-(a.rating||0) : sk==="reviews" ? (a,b) => b.reviews-a.reviews : sk==="distance" ? (a,b) => (a.dist ?? 1e9)-(b.dist ?? 1e9) : sk==="name" ? (a,b) => a.name.localeCompare(b.name) : (a,b) => a.position-b.position);
    $("#count").textContent = all.length ? `${rows.length} of ${all.length} places` : "";
    const nf = Object.values(sel).reduce((n,s) => n + s.size, 0) + (minRating!=null ? 1 : 0) + (maxPrice!=null ? 1 : 0);
    $("#fcount").hidden = !nf; $("#fcount").textContent = nf;
    $("#showResults").textContent = all.length ? `Show ${rows.length} ${rows.length===1 ? "place" : "places"}` : "Close";
    $("#clear").hidden = !(query || nf);
    if (here && !rows.length && all.length){ el.innerHTML = `<div class="empty"><h2>Nothing within ${radiusKm} km</h2>Move the slider to search a wider area.</div>`; return; }
    if (!all.length){ el.innerHTML = `<div class="empty"><h2>Your restaurants are on their way</h2>The first read of your Google Maps list takes about 1–2 minutes. They'll appear here by themselves.</div>`; return; }
    if (!rows.length){ el.innerHTML = `<div class="empty"><h2>No matches</h2>Try removing a filter or a search word.</div>`; return; }
    el.innerHTML = rows.map(placeHtml).join("");
  }

  // ---------- map view ----------
  let view = "list", lastRows = [], map = null, markers = null, meLayer = null, lastFit = "";
  try { if (localStorage.getItem("view") === "map") view = "map"; } catch {}
  const loadLeaflet = () => window.L ? Promise.resolve() : new Promise((ok, fail) => {
    const css = document.createElement("link"); css.rel = "stylesheet";
    css.href = "https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/leaflet.min.css"; document.head.appendChild(css);
    const js = document.createElement("script"); js.src = "https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/leaflet.min.js";
    js.onload = ok; js.onerror = fail; document.head.appendChild(js);
  });
  function setView(v){
    view = v; try { localStorage.setItem("view", v); } catch {}
    $("#viewList").setAttribute("aria-pressed", v === "list"); $("#viewMap").setAttribute("aria-pressed", v === "map");
    $("#list").hidden = v === "map"; $("#mapWrap").hidden = v !== "map";
    if (v === "map") loadLeaflet().then(() => drawMap(lastRows)).catch(() => { $("#mapWrap").innerHTML = '<div class="empty"><h2>The map could not load</h2>Check your connection and try again.</div>'; });
  }
  function popupHtml(p){
    const dir = p.lat != null ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(p.name)}%20${p.lat},${p.lng}` : "#";
    const sub = [esc(p.type), p.rating ? `★ ${p.rating.toFixed(1)}` : "", esc(p.price), p.dist != null ? fmtKm(p.dist) : ""].filter(Boolean).join(" · ");
    return `<b>${esc(p.name)}</b><div class="pop-sub">${sub}</div><div class="pop-acts">` +
      `<a href="${dir}" target="_blank" rel="noopener">Directions</a>` +
      (p.phone ? `<a href="tel:${esc(p.phone.replace(/[^\d+]/g, ""))}">Call</a>` : "") +
      (p.website ? `<a href="${esc(p.website)}" target="_blank" rel="noopener">Website</a>` : "") + `</div>`;
  }
  function drawMap(rows){
    if (!window.L) return;
    if (!map){
      map = L.map("map", { zoomControl: true }).setView([38.72, -9.14], 12);
      L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", { maxZoom: 19, attribution: "© OpenStreetMap" }).addTo(map);
      markers = L.layerGroup().addTo(map);
    }
    setTimeout(() => map.invalidateSize(), 0);
    markers.clearLayers();
    const pts = rows.filter(p => p.lat != null && p.lng != null);
    const accent = getComputedStyle(document.documentElement).getPropertyValue("--accent").trim() || "#2f6b4f";
    pts.forEach(p => L.circleMarker([p.lat, p.lng], { radius: 8, color: "#fff", weight: 2, fillColor: p.visited ? "#8a8f86" : accent, fillOpacity: .95 })
      .bindPopup(popupHtml(p)).bindTooltip(p.name, { direction: "top", offset: [0, -6] }).addTo(markers));
    showMe(false);
    const key = pts.map(p => p.key).join(",") + (here ? `@${radiusKm}` : "");
    if (key !== lastFit){
      lastFit = key;
      const b = L.latLngBounds(pts.map(p => [p.lat, p.lng]));
      if (here) b.extend([here.lat, here.lng]);
      if (b.isValid()) map.fitBounds(b, { padding: [30, 30], maxZoom: 16 });
    }
  }
  function showMe(center){
    if (!map || !here) return;
    if (meLayer) meLayer.remove();
    meLayer = L.layerGroup([
      L.marker([here.lat, here.lng], { icon: L.divIcon({ className: "", html: '<div class="me-dot"></div>', iconSize: [16, 16] }), interactive: false, zIndexOffset: 1000 }),
      L.circle([here.lat, here.lng], { radius: radiusKm * 1000, color: "#1a73e8", weight: 1, fillOpacity: .05, interactive: false }),
    ]).addTo(map);
    if (center) map.setView([here.lat, here.lng], Math.max(map.getZoom(), 14));
  }
  function render(){ const all = merged(); renderFilters(all); renderList(all); }

  // ---------- editing ----------
  $("#list").addEventListener("click", e => {
    const ed = e.target.closest("[data-edit]");
    if (ed){ editing = editing===ed.dataset.edit ? null : ed.dataset.edit; renderList(merged()); lockBody(); if (editing && !isPhone()) $("#f-tags")?.focus(); return; }
    if (e.target.closest("[data-cancel]")){ editing = null; renderList(merged()); lockBody(); }
  });
  $("#list").addEventListener("submit", async e => {
    e.preventDefault();
    const form = e.target, key = form.dataset.form, btn = form.querySelector("button[type=submit]");
    const row = {
      user_id: me.id, place_key: key, name: places.find(p => p.place_key===key)?.name || key,
      phone: $("#f-phone").value.trim() || null, website: $("#f-website").value.trim() || null,
      tags: splitTags($("#f-tags").value), notes: $("#f-notes").value.trim() || null,
      visited: $("#f-visited").checked, updated_at: new Date().toISOString(),
    };
    btn.disabled = true; btn.textContent = "Saving…";
    const { error } = await sb.from("extras").upsert(row);
    if (error){ btn.disabled = false; btn.textContent = "Save"; $("#f-msg").textContent = "Couldn't save. Check your connection and try again."; return; }
    extras[key] = row; editing = null; render(); lockBody();
  });

  // ---------- near me ----------
  function setRadius(v){ radiusKm = v; $("#radius").value = v; $("#radiusOut").textContent = `${v} km`; try { localStorage.setItem("radiusKm", v); } catch {} }
  setRadius(radiusKm);
  $("#radius").addEventListener("input", e => { setRadius(parseInt(e.target.value, 10)); render(); });
  $("#nearBtn").addEventListener("click", () => {
    const btn = $("#nearBtn"), msg = $("#nearMsg");
    if (here){ // turn off
      here = null; btn.setAttribute("aria-pressed", "false"); btn.textContent = "📍 Near me";
      $("#nearRange").hidden = true; $("#sortDistance").hidden = true; msg.textContent = "";
      if ($("#sort").value === "distance") $("#sort").value = "list";
      render(); return;
    }
    if (!navigator.geolocation){ msg.textContent = "This browser can't share your location."; return; }
    btn.disabled = true; btn.textContent = "Finding you…"; msg.textContent = "";
    navigator.geolocation.getCurrentPosition(pos => {
      here = { lat: pos.coords.latitude, lng: pos.coords.longitude };
      btn.disabled = false; btn.setAttribute("aria-pressed", "true"); btn.textContent = "📍 Near me ✓";
      $("#nearRange").hidden = false; $("#sortDistance").hidden = false; $("#sort").value = "distance";
      if (!places.some(p => p.lat != null)) msg.textContent = "Your places don't have map positions yet. They'll appear after the next update.";
      render();
    }, err => {
      btn.disabled = false; btn.textContent = "📍 Near me";
      msg.textContent = err.code === 1 ? "Location is blocked. Allow location for this site in your browser settings, then try again." : "Couldn't find your location. Try again.";
    }, { enableHighAccuracy: false, timeout: 15000, maximumAge: 120000 });
  });

  // ---------- wiring ----------
  let t; $("#q").addEventListener("input", e => { clearTimeout(t); t = setTimeout(() => { query = e.target.value.trim().toLowerCase(); render(); }, 120); });
  $("#sort").addEventListener("change", () => renderList(merged()));
  $("#viewList").addEventListener("click", () => setView("list"));
  $("#viewMap").addEventListener("click", () => setView("map"));
  $("#locBtn").addEventListener("click", () => {
    if (here) return showMe(true);
    if (!navigator.geolocation) return;
    $("#locBtn").setAttribute("aria-busy", "true");
    navigator.geolocation.getCurrentPosition(pos => {
      $("#locBtn").removeAttribute("aria-busy");
      if (meLayer) meLayer.remove();
      meLayer = L.marker([pos.coords.latitude, pos.coords.longitude], { icon: L.divIcon({ className: "", html: '<div class="me-dot"></div>', iconSize: [16, 16] }), interactive: false, zIndexOffset: 1000 }).addTo(map);
      map.setView([pos.coords.latitude, pos.coords.longitude], Math.max(map.getZoom(), 14));
    }, () => { $("#locBtn").removeAttribute("aria-busy"); alert("Allow location access to see where you are."); }, { enableHighAccuracy: true, timeout: 15000, maximumAge: 60000 });
  });
  if (view === "map") setView("map");
  let ft; $("#fq").addEventListener("input", () => { clearTimeout(ft); ft = setTimeout(render, 120); });
  $("#fq").addEventListener("keydown", e => { if (e.key === "Enter") e.target.blur(); });
  const clearAll = () => { query = ""; $("#q").value = ""; $("#fq").value = ""; for (const k in sel) sel[k].clear(); minRating = null; maxPrice = null; render(); };
  $("#clear").addEventListener("click", clearAll);
  $("#clear2").addEventListener("click", () => { for (const k in sel) sel[k].clear(); minRating = null; maxPrice = null; render(); });

  // phones: filters open as a bottom sheet; the header buttons live in a ⋯ menu
  const isPhone = () => matchMedia("(max-width:760px)").matches;
  function lockBody(){ document.body.classList.toggle("locked", isPhone() && (!!editing || $("#filterPanel").classList.contains("open"))); }
  function setSheet(open){
    $("#filterPanel").classList.toggle("open", open); $("#scrim").hidden = !open;
    $("#ftoggle").setAttribute("aria-expanded", open); lockBody();
  }
  $("#ftoggle").addEventListener("click", () => setSheet(true));
  $("#fclose").addEventListener("click", () => setSheet(false));
  $("#showResults").addEventListener("click", () => { setSheet(false); window.scrollTo({ top: 0 }); });
  $("#scrim").addEventListener("click", () => { setSheet(false); setMenu(false); });
  function setMenu(open){ $("#hdrActions").classList.toggle("open", open); $("#menuBtn").setAttribute("aria-expanded", open); }
  $("#menuBtn").addEventListener("click", e => { e.stopPropagation(); setMenu(!$("#hdrActions").classList.contains("open")); });
  document.addEventListener("click", e => { if (!e.target.closest("#hdrActions,#menuBtn")) setMenu(false); });
  $("#hdrActions").addEventListener("click", e => { if (e.target.closest("button")) setMenu(false); });
  document.addEventListener("keydown", e => { if (e.key === "Escape"){ setSheet(false); setMenu(false); if (editing){ editing = null; renderList(merged()); lockBody(); } } });
  $("#q").addEventListener("keydown", e => { if (e.key === "Enter") e.target.blur(); });

  if (!cfg.SUPABASE_URL || /YOUR-PROJECT/.test(cfg.SUPABASE_URL)) {
    setTimeout(() => { show("loginView"); $("#loginMsg").textContent = "This app isn't connected to its database yet."; }, 50);
  }
})();
