-- Lead Desk database. Paste this whole file into the Supabase SQL editor and
-- click Run. Safe to run again: every statement checks before it creates.
--
-- Row level security is ON with no policies, so the public (anon) key can read
-- and write nothing. Only the server, using the service role key from Vercel's
-- environment, can touch these tables.

create table if not exists runs (
  id             bigserial primary key,
  vertical       text not null,
  city           text,
  state          text,
  miles          integer,
  created_at     timestamptz not null default now(),
  found_count    integer not null default 0,
  new_count      integer not null default 0,
  existing_count integer not null default 0
);

create table if not exists leads (
  id              bigserial primary key,
  place_id        text not null unique,          -- Google listing id: the no-duplicates key
  vertical        text not null,                 -- the tab it was first found under; never changes
  name            text not null,
  address         text,
  phone           text,
  website         text,
  rating          numeric,
  review_count    integer,
  score           integer,
  bucket          text,
  track           text,
  confidence      text,
  why             jsonb not null default '[]',
  signals         jsonb not null default '[]',
  processor       jsonb not null default '[]',
  financing       jsonb not null default '[]',
  owner           jsonb,
  decision_makers jsonb not null default '[]',
  campaign        jsonb,
  hours           jsonb,
  source          text,
  market_city     text,
  market_state    text,
  -- Call tracking. Only the app writes these; a new run never overwrites them.
  status          text not null default 'to_call' check (status in ('to_call', 'worked', 'dnc')),
  last_outcome    text,
  last_touch_at   timestamptz,
  callback_on     date,
  notes           text not null default '',
  -- The day this lead was placed on the Today list. Membership only: the
  -- order is recomputed on read. Yesterday's value is simply not today's, so
  -- the list rolls over on its own and nothing has to clean up after it.
  today_on        date,
  -- Walk-in routing (phone repair): the shop's ZIP and map point, and the
  -- flags the route prints (carrier dealer, repair software, POS, new).
  zip             text,
  lat             double precision,
  lng             double precision,
  flags           jsonb not null default '[]',
  first_seen_at   timestamptz not null default now(),
  last_seen_at    timestamptz not null default now(),
  first_run_id    bigint references runs(id) on delete set null,
  last_run_id     bigint references runs(id) on delete set null
);

-- `create table if not exists` above does nothing to a table that already
-- exists, so a column added after the first release needs saying twice: once
-- in the table for a fresh install, once here for an existing one.
alter table leads add column if not exists today_on date;
alter table leads add column if not exists zip text;
alter table leads add column if not exists lat double precision;
alter table leads add column if not exists lng double precision;
alter table leads add column if not exists flags jsonb not null default '[]';

create index if not exists leads_vertical_idx on leads (vertical, status);
create index if not exists leads_callback_idx on leads (callback_on) where callback_on is not null;
create index if not exists leads_today_idx on leads (today_on) where today_on is not null;
create index if not exists leads_zip_idx on leads (vertical, zip);

create table if not exists calls (
  id             bigserial primary key,
  lead_id        bigint not null references leads(id) on delete cascade,
  outcome        text not null constraint calls_outcome_check check (outcome in
                   ('no_answer', 'voicemail', 'talked', 'meeting_set', 'not_a_fit', 'dnc',
                    'statement_received', 'come_back')),
  decision_maker boolean not null default false,
  contact        text not null default '',
  notes          text not null default '',
  callback_on    date,
  call_date      date not null,                  -- the day in Central time, for the daily counter
  called_at      timestamptz not null default now()
);

create index if not exists calls_date_idx on calls (call_date);

-- The walk-in outcomes arrived after the first release. Postgres named the
-- original inline check calls_outcome_check, so replacing it by that name
-- widens an existing database and leaves a fresh one as declared above.
alter table calls drop constraint if exists calls_outcome_check;
alter table calls add constraint calls_outcome_check check (outcome in
  ('no_answer', 'voicemail', 'talked', 'meeting_set', 'not_a_fit', 'dnc',
   'statement_received', 'come_back'));

-- Listings the phone repair sweep looked up and turned away, with the reason:
-- a chain, a duplicate of a stored shop, outside the territory, closed. Kept
-- so the monthly refresh never pays to look one up again or brings it back
-- as new.
create table if not exists excluded_places (
  place_id   text primary key,
  vertical   text not null,
  name       text,
  address    text,
  reason     text not null,
  created_at timestamptz not null default now()
);

-- One row per weekday route. The latest row is the zone rotation pointer:
-- the next route covers the zone after it. lead_ids is the drive order,
-- frozen for the day like the Today list. The start point is not stored.
create table if not exists route_days (
  day        date primary key,
  zone       text not null,
  zone_index integer not null,
  lead_ids   jsonb not null default '[]',
  created_at timestamptz not null default now()
);

-- Scheduled work that must finish once per period, such as the monthly
-- refresh, which may take more than one run to get through.
create table if not exists jobs (
  job          text not null,
  period       text not null,
  completed_at timestamptz not null default now(),
  detail       jsonb,
  primary key (job, period)
);

-- A named filter set: the status filter, the facets, and the open-now toggle,
-- kept so a combination worth building is a click to get back to. Stored here
-- rather than in the browser so a view built at the desk is on the phone too.
create table if not exists saved_views (
  id         bigserial primary key,
  name       text not null,
  tab        text,                              -- where it was saved; null means anywhere
  filter     text,
  facets     jsonb not null default '{}',
  open_only  boolean not null default false,
  position   integer not null default 0,
  created_at timestamptz not null default now()
);

create index if not exists saved_views_order_idx on saved_views (position, id);

alter table runs        enable row level security;
alter table leads       enable row level security;
alter table calls       enable row level security;
alter table saved_views enable row level security;
alter table excluded_places enable row level security;
alter table route_days  enable row level security;
alter table jobs        enable row level security;

-- Save one search run. New businesses are inserted; ones already saved get
-- their score, signals and contact details refreshed, but keep their tab,
-- call status, notes, callback and first-seen date. Returns the run id, the
-- counts, and each lead's saved id and whether it was new.
create or replace function save_run(p_run jsonb, p_leads jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_run_id bigint;
  v_rows   jsonb;
  v_new    integer;
  v_total  integer;
begin
  insert into runs (vertical, city, state, miles, found_count)
  values (p_run->>'vertical', p_run->>'city', p_run->>'state',
          nullif(p_run->>'miles', '')::integer, jsonb_array_length(p_leads))
  returning id into v_run_id;

  with incoming as (
    select * from jsonb_to_recordset(p_leads) as x(
      place_id text, vertical text, name text, address text, phone text, website text,
      rating numeric, review_count integer, score integer, bucket text, track text,
      confidence text, why jsonb, signals jsonb, processor jsonb, financing jsonb,
      owner jsonb, decision_makers jsonb, campaign jsonb, hours jsonb, source text,
      market_city text, market_state text, zip text, lat double precision,
      lng double precision, flags jsonb)
  ),
  saved as (
    insert into leads (place_id, vertical, name, address, phone, website, rating,
      review_count, score, bucket, track, confidence, why, signals, processor,
      financing, owner, decision_makers, campaign, hours, source, market_city,
      market_state, zip, lat, lng, flags, first_run_id, last_run_id)
    select place_id, vertical, name, address, phone, website, rating, review_count,
      score, bucket, track, confidence, coalesce(why, '[]'), coalesce(signals, '[]'),
      coalesce(processor, '[]'), coalesce(financing, '[]'), owner,
      coalesce(decision_makers, '[]'), campaign, hours, source, market_city,
      market_state, zip, lat, lng, coalesce(flags, '[]'), v_run_id, v_run_id
    from incoming
    on conflict (place_id) do update set
      name = excluded.name,
      address = excluded.address,
      phone = coalesce(excluded.phone, leads.phone),
      website = coalesce(excluded.website, leads.website),
      rating = excluded.rating,
      review_count = excluded.review_count,
      score = excluded.score,
      bucket = excluded.bucket,
      track = excluded.track,
      confidence = excluded.confidence,
      why = excluded.why,
      signals = excluded.signals,
      processor = excluded.processor,
      financing = excluded.financing,
      owner = coalesce(excluded.owner, leads.owner),
      decision_makers = excluded.decision_makers,
      campaign = excluded.campaign,
      hours = coalesce(excluded.hours, leads.hours),
      zip = coalesce(excluded.zip, leads.zip),
      lat = coalesce(excluded.lat, leads.lat),
      lng = coalesce(excluded.lng, leads.lng),
      -- Flags are written whole by the phone repair sweep, its only source,
      -- so a flag that no longer applies (new last month) comes off.
      flags = excluded.flags,
      last_seen_at = now(),
      last_run_id = v_run_id
    returning id, place_id, status, (xmax = 0) as is_new
  )
  select coalesce(jsonb_agg(jsonb_build_object(
           'id', id, 'place_id', place_id, 'status', status, 'is_new', is_new)), '[]'),
         count(*) filter (where is_new),
         count(*)
    into v_rows, v_new, v_total
    from saved;

  update runs set new_count = v_new, existing_count = v_total - v_new where id = v_run_id;

  return jsonb_build_object('run_id', v_run_id, 'new_count', v_new,
                            'existing_count', v_total - v_new, 'leads', v_rows);
end;
$$;

revoke all on function save_run(jsonb, jsonb) from public, anon, authenticated;
grant execute on function save_run(jsonb, jsonb) to service_role;
