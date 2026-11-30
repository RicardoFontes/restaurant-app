// Quick check, no installs needed: is any list due for an update?
// Prints "due=true" or "due=false" for GitHub Actions.
const DUE_AFTER_HOURS = 20;
const res = await fetch(`${process.env.SUPABASE_URL}/rest/v1/lists?select=synced_at,attempted_at,refresh_requested_at`, {
  headers: { apikey: process.env.SUPABASE_SERVICE_ROLE_KEY, Authorization: `Bearer ${process.env.SUPABASE_SERVICE_ROLE_KEY}` },
});
if (!res.ok) { console.error(`Supabase answered ${res.status}: ${await res.text()}`); process.exit(1); }
const now = Date.now();
const due = (await res.json()).some(l => {
  const last = Math.max(l.synced_at ? Date.parse(l.synced_at) : 0, l.attempted_at ? Date.parse(l.attempted_at) : 0);
  const req = l.refresh_requested_at ? Date.parse(l.refresh_requested_at) : 0;
  return !last || req > last || now - last > DUE_AFTER_HOURS * 3600e3;
});
console.log(`due=${due}`);
