# My Restaurants

A small web app to search and filter restaurants saved in a Google Maps list, with your own notes, phone numbers, tags and a "visited" mark.

- **Website:** `docs/` (static, served by GitHub Pages)
- **Login and data:** Supabase (free plan)
- **Daily update:** `.github/workflows/update.yml` checks every 30 minutes and reads the Google Maps list when it is due (once a day, or after "Update now" in the app).

## Setup

1. **Database:** in Supabase, open SQL Editor → New query, paste `supabase/schema.sql`, Run.
2. **Login:** Supabase → Authentication → Users → Add user → Create new user (email + password, tick "Auto Confirm User").
   Also turn off sign-ups: Authentication → Sign In / Providers → turn off "Allow new users to sign up".
3. **App config:** put the Project URL and anon public key in `docs/config.js`.
4. **Secrets for the daily update:** GitHub repo → Settings → Secrets and variables → Actions → New repository secret:
   - `SUPABASE_URL` = the Project URL
   - `SUPABASE_SERVICE_ROLE_KEY` = Supabase → Project Settings → API keys → `service_role` (secret, never put it in the website)
5. **Website:** GitHub repo → Settings → Pages → Deploy from a branch → `main` / `/docs`.

## Notes

- Google offers no official way to read saved lists. The update job opens the shared list in a headless browser, like a person would. If Google changes its page, `scraper/parse.mjs` may need adjusting.
- GitHub pauses scheduled workflows in repositories with no commits for 60 days. If updates stop, open Actions → "Update restaurant lists" → Enable workflow.
- Test the list reader without a database: Actions → "Update restaurant lists" → Run workflow → paste a list link into "test_url".
