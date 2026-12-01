// Looks up each place's price on Google Places (needs GOOGLE_PLACES_KEY).
// Uses Text Search (New): the place's name, close to its saved coordinates.
const LEVELS = { PRICE_LEVEL_FREE: 0, PRICE_LEVEL_INEXPENSIVE: 1, PRICE_LEVEL_MODERATE: 2, PRICE_LEVEL_EXPENSIVE: 3, PRICE_LEVEL_VERY_EXPENSIVE: 4 };
const SYMBOL = { EUR: "€", USD: "$", GBP: "£" };

function metres(a, b) {
  const R = 6371e3, r = x => x * Math.PI / 180;
  const dLat = r(b.lat - a.lat), dLng = r(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(r(a.lat)) * Math.cos(r(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

// Returns { price_level, price_min, price_max, price_currency, price } (values may be null).
export async function lookupPrice(key, p) {
  const res = await fetch("https://places.googleapis.com/v1/places:searchText", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Goog-Api-Key": key,
      "X-Goog-FieldMask": "places.displayName,places.location,places.priceLevel,places.priceRange",
    },
    body: JSON.stringify({
      textQuery: p.name, languageCode: "en", pageSize: 3,
      locationBias: { circle: { center: { latitude: p.lat, longitude: p.lng }, radius: 300 } },
    }),
  });
  if (!res.ok) {
    const t = await res.text();
    const err = new Error(`Google Places ${res.status}: ${t.slice(0, 200)}`);
    err.status = res.status; throw err;
  }
  const { places = [] } = await res.json();
  const near = places
    .map(x => ({ x, d: x.location ? metres({ lat: p.lat, lng: p.lng }, { lat: x.location.latitude, lng: x.location.longitude }) : 1e9 }))
    .filter(o => o.d < 250).sort((a, b) => a.d - b.d)[0]?.x;
  const out = { price_level: null, price_min: null, price_max: null, price_currency: null, price: null };
  if (!near) return out;
  out.price_level = LEVELS[near.priceLevel] ?? null;
  const s = near.priceRange?.startPrice, e = near.priceRange?.endPrice;
  if (s) {
    out.price_currency = s.currencyCode || null;
    out.price_min = Number(s.units || 0);
    out.price_max = e ? Number(e.units || 0) : null;
  }
  const sym = SYMBOL[out.price_currency] || (out.price_currency ? out.price_currency + " " : "€");
  if (out.price_min != null) out.price = out.price_max != null ? `${sym}${out.price_min}–${out.price_max}` : `${sym}${out.price_min}+`;
  else if (out.price_level) out.price = "€".repeat(out.price_level);
  // no level but a range: estimate the level from the top of the range (per person)
  if (out.price_level == null && out.price_min != null) {
    const top = out.price_max ?? out.price_min * 1.5;
    out.price_level = top <= 10 ? 1 : top <= 25 ? 2 : top <= 50 ? 3 : 4;
  }
  return out;
}
