// Turns the text Google Maps shows for a shared saved list into places.
// The list panel reads like:
//   Restaurantes
//   Owner Name · 3 places · Shared list
//   Save / Share
//   O Galito            <- name
//   4.1(692)            <- rating (reviews), sometimes "· €10–20"
//   Restaurant          <- type of place
//   #datenight #outdoor <- optional note on the place
const RATING = /^(\d[.,]\d)\s*(?:\(([\d.,\s]+)\))?\s*(?:·\s*(.+))?$/;
const NOISE = /^(Save|Share|Saved|Recents|Get app|Search Google Maps|Collapse side panel|Shared list|Partilhar|Guardar)$/i;

export function placeKey(name) {
  return String(name).normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase()
    .replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 150) || "place";
}

export function tagsFromNote(note) {
  return (String(note || "").match(/#[^#,]+/g) || []).map(t => t.slice(1).trim().toLowerCase()).filter(Boolean);
}

export function coordsFromUrl(url) {
  const m = String(url).match(/!3d(-?\d+(?:\.\d+)?)!4d(-?\d+(?:\.\d+)?)/) || String(url).match(/@(-?\d+\.\d+),(-?\d+\.\d+)/);
  return m ? { lat: parseFloat(m[1]), lng: parseFloat(m[2]) } : { lat: null, lng: null };
}

export function parseList(raw) {
  const lines = String(raw).split("\n").map(s => s.trim()).filter(Boolean);
  const head = lines.findIndex(l => /\d+\s+(places?|locais|lugares)\b/i.test(l));
  const total = head >= 0 ? parseInt(lines[head].match(/(\d+)\s+(places?|locais|lugares)/i)[1], 10) : null;
  const listName = head > 0 ? lines[head - 1] : null;
  const body = lines.slice(head + 1).filter(l => !NOISE.test(l));
  const out = [];
  let cur = null;
  for (let k = 0; k < body.length; k++) {
    const l = body[k], m = l.match(RATING);
    if (m && cur && cur._s === "name") {
      cur.rating = parseFloat(m[1].replace(",", "."));
      cur.reviews = m[2] ? parseInt(m[2].replace(/[.,\s]/g, ""), 10) : null;
      if (m[3] && /[€$£]/.test(m[3])) cur.price = m[3].trim();
      cur._s = "rating"; continue;
    }
    if (cur && cur._s === "rating") { cur.type = l; cur._s = "type"; continue; }
    if (body[k + 1] && RATING.test(body[k + 1])) {
      if (cur) out.push(cur);
      cur = { name: l, type: null, rating: null, reviews: null, price: null, note: "", _s: "name" };
      continue;
    }
    if (cur) {
      if (/^[€$£]{1,4}$|^[€$£]\s?\d/.test(l)) cur.price = l;
      else if (l !== "·") cur.note = cur.note ? cur.note + " " + l : l;
    }
  }
  if (cur) out.push(cur);
  const seen = new Set();
  const places = out.filter(p => !seen.has(p.name) && seen.add(p.name)).map(p => {
    delete p._s;
    return { ...p, tags: tagsFromNote(p.note) };
  });
  return { listName, total, places };
}

// Google sends the whole list as data ("entitylist/getlist"). Each place has its name, note,
// coordinates and Google id (cid), even places with no rating yet.
export function placesFromGetlist(body) {
  const data = JSON.parse(String(body).replace(/^\)\]\}'\s*/, ""));
  const root = data?.[0];
  const items = Array.isArray(root?.[8]) ? root[8] : [];
  const out = [];
  for (const it of items) {
    const name = it?.[2];
    if (!name) continue;
    const geo = it?.[1]?.[5] || [], ids = it?.[1]?.[6] || [];
    let cid = null;
    try { if (ids[1]) cid = BigInt.asUintN(64, BigInt(ids[1])).toString(); } catch {}
    out.push({ name, note: it?.[3] || "", lat: geo[2] ?? null, lng: geo[3] ?? null, cid });
  }
  return { listName: root?.[4] || null, places: out };
}
