-- Price range from Google Places (run once in Supabase > SQL Editor)
alter table public.places add column if not exists price_level smallint;      -- 1 (€) to 4 (€€€€), 0 = free
alter table public.places add column if not exists price_min numeric;         -- per person, when Google has a range
alter table public.places add column if not exists price_max numeric;
alter table public.places add column if not exists price_currency text;
alter table public.places add column if not exists price_checked_at timestamptz;
