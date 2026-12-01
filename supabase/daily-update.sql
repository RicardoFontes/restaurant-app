-- Daily update + keep-alive. Paste into Supabase: SQL Editor -> New query -> Run.
-- Every day at 06:00 (UTC) Supabase asks for an update, which starts the GitHub job
-- (via live-update.sql). The job reads the Google Maps list and writes to the database,
-- so the project never sits idle long enough for the free plan to pause it.
create extension if not exists pg_cron;

select cron.schedule(
  'daily-restaurant-update',
  '0 6 * * *',
  $$ update public.lists set refresh_requested_at = now() $$
);
