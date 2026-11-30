-- Restaurant app database. Paste into Supabase: SQL Editor -> New query -> Run.

-- One row per person: which Google Maps list to read, and its update status.
create table if not exists public.lists (
  user_id uuid primary key references auth.users(id) on delete cascade,
  list_url text not null,
  list_name text,
  total integer,
  synced_at timestamptz,            -- last successful update
  attempted_at timestamptz,          -- last update attempt, successful or not
  status text,                       -- 'ok', 'partial', or an error message from the last update
  refresh_requested_at timestamptz,  -- set by the app's "Update now" button
  created_at timestamptz not null default now()
);

-- Places read from Google Maps. Written only by the daily update job.
create table if not exists public.places (
  user_id uuid not null references auth.users(id) on delete cascade,
  place_key text not null,           -- slug of the place name
  name text not null,
  type text,
  rating numeric,
  reviews integer,
  price text,
  google_note text,                  -- the note on the place in the Google Maps list
  google_tags text[] not null default '{}',
  phone text,
  website text,
  address text,
  lat double precision,
  lng double precision,
  maps_url text,
  details_at timestamptz,            -- when phone/website/address were last read
  position integer,
  last_seen timestamptz not null default now(),
  primary key (user_id, place_key)
);

-- The person's own info per place. Never touched by the update job.
create table if not exists public.extras (
  user_id uuid not null references auth.users(id) on delete cascade,
  place_key text not null,
  name text,
  notes text,
  phone text,
  website text,
  tags text[] not null default '{}',
  visited boolean not null default false,
  updated_at timestamptz not null default now(),
  primary key (user_id, place_key)
);

alter table public.lists  enable row level security;
alter table public.places enable row level security;
alter table public.extras enable row level security;

-- Each signed-in person sees and edits only their own rows.
drop policy if exists "own list read" on public.lists;
drop policy if exists "own list insert" on public.lists;
drop policy if exists "own list update" on public.lists;
create policy "own list read"   on public.lists for select using (auth.uid() = user_id);
create policy "own list insert" on public.lists for insert with check (auth.uid() = user_id);
create policy "own list update" on public.lists for update using (auth.uid() = user_id) with check (auth.uid() = user_id);

drop policy if exists "own places read" on public.places;
create policy "own places read" on public.places for select using (auth.uid() = user_id);

drop policy if exists "own extras all" on public.extras;
create policy "own extras all" on public.extras for all using (auth.uid() = user_id) with check (auth.uid() = user_id);
