import { parseList, placeKey, coordsFromUrl } from "./parse.mjs";
import assert from "node:assert/strict";
const raw = `Restaurantes
Ricardo Fontes · 3 places · Shared list


Save

Share
O Galito
4.1(692)
Restaurant
#datenight #outdoor
Rose Garden - Brunch & Café
4.5(320) · €10–20
Brunch restaurant
Doces da Ramada
4.4(1,888)
Pastry shop`;
const r = parseList(raw);
assert.equal(r.listName, "Restaurantes");
assert.equal(r.total, 3);
assert.equal(r.places.length, 3);
assert.deepEqual(r.places[0].tags, ["datenight", "outdoor"]);
assert.equal(r.places[1].price, "€10–20");
assert.equal(r.places[2].reviews, 1888);
assert.equal(placeKey("Rose Garden - Brunch & Café"), "rose-garden-brunch-cafe");
assert.deepEqual(coordsFromUrl("x!8m2!3d38.8029301!4d-9.1914715!16s"), { lat: 38.8029301, lng: -9.1914715 });
console.log("parse tests passed");
