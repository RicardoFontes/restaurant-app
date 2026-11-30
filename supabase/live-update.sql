-- Live updates: when the app asks for an update, start the GitHub job right away.
-- Paste into Supabase: SQL Editor -> New query -> Run.
-- Before running, store your GitHub token once (see README, "Live updates"):
--   select vault.create_secret('PASTE_YOUR_GITHUB_TOKEN', 'github_token');

create extension if not exists pg_net;

create or replace function public.start_list_update()
returns trigger
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  token text;
begin
  -- at most one start per minute per person
  if tg_op = 'UPDATE' and old.refresh_requested_at is not null
     and new.refresh_requested_at < old.refresh_requested_at + interval '60 seconds' then
    return new;
  end if;

  select decrypted_secret into token from vault.decrypted_secrets where name = 'github_token' limit 1;
  if token is null then
    return new;  -- no token stored yet: the 30-minute schedule still picks it up
  end if;

  perform net.http_post(
    url := 'https://api.github.com/repos/RicardoFontes/restaurant-app/actions/workflows/update.yml/dispatches',
    body := '{"ref":"main"}'::jsonb,
    headers := jsonb_build_object(
      'Authorization', 'Bearer ' || token,
      'Accept', 'application/vnd.github+json',
      'X-GitHub-Api-Version', '2022-11-28',
      'User-Agent', 'restaurant-app',
      'Content-Type', 'application/json'
    )
  );
  return new;
end;
$$;

drop trigger if exists lists_start_update on public.lists;
create trigger lists_start_update
  after insert or update of refresh_requested_at on public.lists
  for each row
  when (new.refresh_requested_at is not null)
  execute function public.start_list_update();
