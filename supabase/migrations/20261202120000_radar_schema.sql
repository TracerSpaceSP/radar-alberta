-- Radar Alberta: job data, LMIA history and the 7-hour ingest loop.
-- Private tables live in schema "radar" (not exposed by the Data API). The site reads one public RPC: public.radar_jobs().

create extension if not exists pg_cron;
create extension if not exists pg_net with schema extensions;

create schema if not exists radar;
revoke all on schema radar from public, anon, authenticated;

create table radar.jobs (
  id             text primary key,
  source         text not null default 'jobbank',
  title          text not null,
  employer       text not null,
  city           text not null,
  posted         date,
  wage_min       numeric,
  wage_max       numeric,
  wage_unit      text check (wage_unit in ('hour', 'year', 'month', 'week', 'biweek')),
  wage_hour_min  numeric,
  wage_hour_max  numeric,
  telework       text,
  lmia_status    text not null default 'requested' check (lmia_status in ('requested', 'approved')),
  noc            text,
  requirements   text,
  details_at     timestamptz,
  lmia_positions int not null default 0,
  lmia_quarters  int not null default 0,
  active         boolean not null default true,
  first_seen     timestamptz not null default now(),
  last_seen      timestamptz not null default now(),
  closed_at      timestamptz
);
create index jobs_active_posted on radar.jobs (posted desc) where active;
create index jobs_details_todo on radar.jobs (posted desc) where active and details_at is null;

-- Positive LMIA employer lists (open.canada.ca, quarterly), Alberta rows only.
create table radar.lmia_positive (
  id                 bigint generated always as identity primary key,
  quarter            text not null,
  stream             text,
  employer           text not null,
  address            text,
  occupation         text,
  approved_lmias     int,
  approved_positions int
);
create index lmia_positive_quarter on radar.lmia_positive (quarter);

create table radar.lmia_employers (
  name_norm text primary key,
  positions int not null,
  quarters  int not null
);

create table radar.ingest_runs (
  id           bigint generated always as identity primary key,
  source       text not null default 'jobbank',
  status       text not null default 'running' check (status in ('running', 'done', 'failed')),
  phase        text not null default 'search' check (phase in ('search', 'details', 'finalize')),
  next_page    int not null default 1,
  pages_done   int not null default 0,
  jobs_seen    int not null default 0,
  jobs_new     int not null default 0,
  details_done int not null default 0,
  jobs_closed  int not null default 0,
  errors       int not null default 0,
  last_error   text,
  lease_until  timestamptz,
  started_at   timestamptz not null default now(),
  finished_at  timestamptz
);

-- Per-IP counter for the resume agents (hashed IP, pruned daily).
create table radar.api_hits (
  ip_hash text not null,
  at      timestamptz not null default now()
);
create index api_hits_ip_at on radar.api_hits (ip_hash, at);

alter table radar.jobs enable row level security;
alter table radar.lmia_positive enable row level security;
alter table radar.lmia_employers enable row level security;
alter table radar.ingest_runs enable row level security;
alter table radar.api_hits enable row level security;

-- Employer-name normalization, same rules as tools/build_data.py.
create or replace function radar.norm(n text) returns text
language sql immutable parallel safe set search_path = '' as $$
  select btrim(regexp_replace(regexp_replace(regexp_replace(
           replace(lower(coalesce(n, '')), '&', ' and '),
           '[^a-z0-9 ]', ' ', 'g'),
           '\y(inc|incorporated|ltd|limited|corp|corporation|co|company|llp|lp|ulc|the|canada|alberta)\y', ' ', 'g'),
           '\s+', ' ', 'g'))
$$;

create or replace function radar.employer_names(employer text) returns setof text
language sql immutable parallel safe set search_path = '' as $$
  select distinct radar.norm(p)
  from regexp_split_to_table(employer,
         '\s+(o/a|dba|d\.b\.a\.|operating as|c\.o\.b\.|carrying on business as)\s+|\s*/\s*', 'i') as p
  where radar.norm(p) <> ''
$$;

-- Rebuild employer history and stamp it on every job.
create or replace function radar.refresh_lmia() returns int
language plpgsql set search_path = '' as $$
declare changed int;
begin
  truncate radar.lmia_employers;
  insert into radar.lmia_employers (name_norm, positions, quarters)
  select n, sum(coalesce(p.approved_positions, 0)), count(distinct p.quarter)
  from radar.lmia_positive p, radar.employer_names(p.employer) n
  group by n;

  update radar.jobs j
  set lmia_positions = x.p, lmia_quarters = x.q
  from (
    select j2.id, coalesce(max(e.positions), 0) p, coalesce(max(e.quarters), 0) q
    from radar.jobs j2
    left join lateral radar.employer_names(j2.employer) n on true
    left join radar.lmia_employers e on e.name_norm = n
    group by j2.id
  ) x
  where x.id = j.id and (j.lmia_positions, j.lmia_quarters) is distinct from (x.p, x.q);
  get diagnostics changed = row_count;
  return changed;
end $$;

-- True when the ingest function has work: a run in progress whose lease expired, or the last run is old enough.
create or replace function radar.tick_needed(p_every interval default '7 hours') returns boolean
language sql stable set search_path = '' as $$
  select case
    when exists (select 1 from radar.ingest_runs where status = 'running')
      then exists (select 1 from radar.ingest_runs where status = 'running' and (lease_until is null or lease_until < now()))
    else not exists (
      select 1 from radar.ingest_runs
      where (status = 'done' and started_at > now() - p_every)
         or (status = 'failed' and finished_at > now() - interval '1 hour'))
  end
$$;

-- Claim the next slice of work. Returns null when another tick holds the lease or nothing is due.
create or replace function radar.claim_tick(p_every interval default '7 hours', p_lease interval default '140 seconds')
returns radar.ingest_runs
language plpgsql set search_path = '' as $$
declare r radar.ingest_runs;
begin
  if not pg_try_advisory_xact_lock(hashtext('radar_ingest')) then return null; end if;
  select * into r from radar.ingest_runs where status = 'running' order by id desc limit 1;
  if found then
    if r.lease_until is not null and r.lease_until > now() then return null; end if;
    update radar.ingest_runs set lease_until = now() + p_lease where id = r.id returning * into r;
    return r;
  end if;
  if not radar.tick_needed(p_every) then return null; end if;
  insert into radar.ingest_runs (lease_until) values (now() + p_lease) returning * into r;
  return r;
end $$;

-- The only thing the public site reads: active jobs in the compact shape the front end uses.
create or replace function public.radar_jobs() returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'updated_at', (select max(finished_at) from radar.ingest_runs where status = 'done'),
    'jobs', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', id, 't', title, 'e', employer, 'c', city, 'd', posted,
        'w', case when wage_unit is null then null
                  else jsonb_build_array(wage_min, wage_max, wage_unit, wage_hour_min, wage_hour_max) end,
        'tw', telework, 'lm', lmia_status, 'hp', lmia_positions, 'hq', lmia_quarters, 'n', noc
      ) order by posted desc nulls last, id)
      from radar.jobs where active), '[]'::jsonb))
$$;
revoke all on function public.radar_jobs() from public;
grant execute on function public.radar_jobs() to anon, authenticated;

-- Ingest health, for a status badge or monitoring.
create or replace function public.radar_status() returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(to_jsonb(r) - 'lease_until' - 'last_error' order by r.id desc), '[]'::jsonb)
  from (select * from radar.ingest_runs order by id desc limit 5) r
$$;
revoke all on function public.radar_status() from public;
grant execute on function public.radar_status() to anon, authenticated;
