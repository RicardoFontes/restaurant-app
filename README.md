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

## Live updates ("Update now" and opening the app)

The app asks for an update when it is opened and when "Update now" is pressed. A database trigger then starts the GitHub job right away (about 1–2 minutes end to end) instead of waiting for the 30-minute schedule.

1. GitHub → your avatar → Settings → Developer settings → Personal access tokens → Fine-grained tokens → Generate new token.
   - Repository access: Only select repositories → `restaurant-app`
   - Permissions → Repository permissions → Actions: Read and write
   - Expiration: the longest available (renew it when GitHub emails you)
2. Supabase → SQL Editor → New query, run (with your token in place of the placeholder):
   `select vault.create_secret('PASTE_YOUR_GITHUB_TOKEN', 'github_token');`
3. Supabase → SQL Editor → New query, paste `supabase/live-update.sql`, Run.

## Daily update and keep-alive

Run `supabase/daily-update.sql` once in the Supabase SQL Editor. Supabase then requests an update every day at 06:00 UTC, which starts the GitHub job. This keeps the free Supabase project active (free projects pause after about a week without use) and does not depend on GitHub's own schedule, which GitHub turns off in repositories with no commits for 60 days.

The GitHub token stored in Supabase expires on the date you chose; GitHub emails you before that. Create a new one and run `select vault.update_secret((select id from vault.secrets where name = 'github_token'), 'NEW_TOKEN');`

## Prices (optional, Google Places)

Google Maps hides prices from the updater, so prices come from Google Places:

1. In Google Cloud console create a project, turn on billing, enable **Places API (New)** and create an API key restricted to that API.
2. Run `supabase/price.sql` once in Supabase > SQL Editor.
3. Add the key as GitHub secret `GOOGLE_PLACES_KEY`.

Each update looks up places that have no price yet and checks each place again after 180 days. Lookups are capped at 150 a day and 900 a month (Google gives 1,000 free a month); when a cap or a Google quota is reached, prices simply continue the next day.
