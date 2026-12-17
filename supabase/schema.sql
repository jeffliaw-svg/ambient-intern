-- Context Chief: accounts, synced profiles and usage tracking.
-- Paste this whole file into Supabase > SQL Editor > New query, and click Run.
-- Safe to run more than once.
--
-- Privacy: nothing here holds transcripts or names heard in conversation.
-- Only the server (with the secret key) can read or write these tables;
-- the public key used by the browser can't see any of it.

create table if not exists public.profiles (
  user_id    uuid primary key references auth.users on delete cascade,
  email      text,
  profile    jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);

-- Each browser makes a random device id. Usage is counted per device, and a
-- device is tied to a person when they sign in on it.
create table if not exists public.devices (
  device_id  text primary key,
  user_id    uuid references auth.users on delete cascade,
  email      text,
  linked_at  timestamptz not null default now()
);

create table if not exists public.usage_daily (
  device_id      text not null,
  day            date not null default (now() at time zone 'utc')::date,
  sessions       int not null default 0,
  listen_minutes numeric not null default 0,
  spot_calls     int not null default 0,
  lookups        int not null default 0,
  deeper_lookups int not null default 0,
  api_cost_usd   numeric not null default 0,
  primary key (device_id, day)
);

-- People who entered the access code once while signed in; their sign-in
-- is enough from then on.
create table if not exists public.members (
  user_id   uuid primary key references auth.users on delete cascade,
  email     text,
  joined_at timestamptz not null default now()
);

-- One row per person per day once they pass the listening alert threshold,
-- so the alert email goes out only once.
create table if not exists public.usage_alerts (
  email   text not null,
  day     date not null,
  sent_at timestamptz not null default now(),
  primary key (email, day)
);

alter table public.members      enable row level security;
alter table public.usage_alerts enable row level security;
alter table public.profiles    enable row level security;
alter table public.devices     enable row level security;
alter table public.usage_daily enable row level security;
-- No policies on purpose: the browser's public key gets nothing.

create or replace function public.track_usage(
  p_device text, p_sessions int, p_minutes numeric, p_spots int,
  p_lookups int, p_deeper int, p_cost numeric
) returns void language sql security definer set search_path = public as $$
  insert into usage_daily (device_id, day, sessions, listen_minutes, spot_calls, lookups, deeper_lookups, api_cost_usd)
  values (p_device, (now() at time zone 'utc')::date, p_sessions, p_minutes, p_spots, p_lookups, p_deeper, p_cost)
  on conflict (device_id, day) do update set
    sessions       = usage_daily.sessions + excluded.sessions,
    listen_minutes = usage_daily.listen_minutes + excluded.listen_minutes,
    spot_calls     = usage_daily.spot_calls + excluded.spot_calls,
    lookups        = usage_daily.lookups + excluded.lookups,
    deeper_lookups = usage_daily.deeper_lookups + excluded.deeper_lookups,
    api_cost_usd   = usage_daily.api_cost_usd + excluded.api_cost_usd;
$$;
revoke all on function public.track_usage(text, int, numeric, int, int, int, numeric) from public, anon, authenticated;

-- Transcription is billed by the minute ($0.0048/min, Deepgram Nova-3 streaming);
-- everything else (models and search) is in api_cost_usd.
create or replace view public.usage_daily_by_person with (security_invoker = true) as
select u.day,
       coalesce(d.email, 'device ' || left(u.device_id, 8)) as person,
       sum(u.sessions) as sessions,
       round(sum(u.listen_minutes), 1) as listen_minutes,
       sum(u.lookups) as lookups,
       sum(u.deeper_lookups) as deeper_lookups,
       sum(u.spot_calls) as spot_calls,
       round(sum(u.api_cost_usd), 4) as api_cost_usd,
       round(sum(u.api_cost_usd) + sum(u.listen_minutes) * 0.0048, 4) as est_cost_usd
from public.usage_daily u left join public.devices d using (device_id)
group by 1, 2;

create or replace view public.usage_by_person with (security_invoker = true) as
select person,
       min(day) as first_day,
       max(day) as last_day,
       count(*) as active_days,
       sum(sessions) as sessions,
       round(sum(listen_minutes), 1) as listen_minutes,
       sum(lookups) as lookups,
       sum(deeper_lookups) as deeper_lookups,
       round(sum(est_cost_usd), 2) as est_cost_usd,
       round(sum(est_cost_usd) / nullif(sum(listen_minutes) / 60, 0), 2) as cost_per_listening_hour
from public.usage_daily_by_person
group by person;

revoke all on public.usage_daily_by_person, public.usage_by_person from anon, authenticated;
