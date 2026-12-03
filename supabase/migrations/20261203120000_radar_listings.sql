-- Aggregator: Alberta jobs from job-search APIs (Adzuna, Jooble) and company career pages (Ashby, Greenhouse, Lever).
-- Kept apart from radar.jobs, whose Job Bank crawl has its own LMIA and expiry rules. The site reads one RPC:
-- public.radar_listings(). Data stays in the database (not in the public repo): Adzuna and Jooble terms restrict
-- republishing their data, and a git history could not be purged if access ends.

create table radar.listings (
  chave           text primary key,            -- dedup key: normalized title | company | city
  id              text not null,               -- "<source key>:<id at the source>" of the version shown
  titulo          text not null,
  empresa         text not null default '',
  cidade          text not null default '',
  provincia       text not null default 'AB',
  area            text not null,
  resumo          text,
  salario_min     numeric,
  salario_max     numeric,
  salario_unidade text check (salario_unidade in ('hora', 'ano')),
  moeda           text not null default 'CAD',
  tipo_contrato   text check (tipo_contrato in ('integral', 'parcial', 'temporario')),
  publicada_em    timestamptz not null,
  link            text not null,               -- the source's own URL, unmodified (Adzuna redirect_url)
  fonte           text not null,               -- adzuna | jooble | empresa
  fontes_extras   jsonb not null default '[]', -- other sources of the same job: [{fonte, link}]
  categoria_fonte text,                        -- the source's category, kept to tune the classifier
  lmia_positions  int not null default 0,      -- employer history in the positive LMIA lists (radar.lmia_employers)
  lmia_quarters   int not null default 0,
  first_seen      timestamptz not null default now(),
  last_seen       timestamptz not null default now()
);
create index listings_publicada on radar.listings (publicada_em desc);
create index listings_id on radar.listings (id text_pattern_ops);
alter table radar.listings enable row level security;

create table radar.listing_runs (
  id          bigint generated always as identity primary key,
  status      text not null default 'running' check (status in ('running', 'done', 'failed')),
  started_at  timestamptz not null default now(),
  finished_at timestamptz,
  lease_until timestamptz,
  fontes      jsonb not null default '{}',     -- per source key: {ok, vagas, chamadas, erro}
  novas       int not null default 0,
  atualizadas int not null default 0,
  removidas   int not null default 0,
  outros      text[] not null default '{}',    -- titles classified as "Outros" (sample), to grow palavras-chave.json
  last_error  text
);
alter table radar.listing_runs enable row level security;

-- Due when no run holds a live lease, the last good run is 7 hours old and no run failed in the last hour.
create or replace function radar.listings_due(p_every interval default '7 hours') returns boolean
language sql stable set search_path = '' as $$
  select not exists (
    select 1 from radar.listing_runs
    where (status = 'running' and lease_until > now())
       or (status = 'done' and started_at > now() - p_every)
       or (status = 'failed' and finished_at > now() - interval '1 hour'))
$$;

-- Start a run. A run still "running" after its lease crashed (wall-clock limit): close it as failed first.
create or replace function radar.claim_listing_run(p_every interval default '7 hours', p_lease interval default '170 seconds')
returns radar.listing_runs
language plpgsql set search_path = '' as $$
declare r radar.listing_runs;
begin
  if not pg_try_advisory_xact_lock(hashtext('radar_listings')) then return null; end if;
  update radar.listing_runs set status = 'failed', finished_at = now(), last_error = coalesce(last_error, 'lease expired')
  where status = 'running' and lease_until < now();
  if not radar.listings_due(p_every) then return null; end if;
  insert into radar.listing_runs (lease_until) values (now() + p_lease) returning * into r;
  return r;
end $$;

-- Employer history for every listing, same matching as radar.refresh_lmia() uses for Job Bank.
create or replace function radar.stamp_listings_lmia() returns int
language plpgsql set search_path = '' as $$
declare changed int;
begin
  update radar.listings l
  set lmia_positions = x.p, lmia_quarters = x.q
  from (
    select l2.chave, coalesce(max(e.positions), 0) p, coalesce(max(e.quarters), 0) q
    from radar.listings l2
    left join lateral radar.employer_names(l2.empresa) n on true
    left join radar.lmia_employers e on e.name_norm = n
    group by l2.chave
  ) x
  where x.chave = l.chave and (l.lmia_positions, l.lmia_quarters) is distinct from (x.p, x.q);
  get diagnostics changed = row_count;
  return changed;
end $$;

-- pg_cron checks every 10 minutes; pg_net calls the Edge Function only when a run is due.
create or replace function radar.kick_listings() returns bigint
language plpgsql security definer set search_path = '' as $$
begin
  if not radar.listings_due() then return null; end if;
  return net.http_post(
    url := 'https://scmqntgxetacfnyqgwbr.supabase.co/functions/v1/aggregate',
    headers := '{"Content-Type": "application/json"}'::jsonb,
    body := '{}'::jsonb,
    timeout_milliseconds := 10000);
end $$;
revoke all on function radar.kick_listings() from public;

select cron.schedule('radar-listings', '*/10 * * * *', 'select radar.kick_listings()');

-- What the jobs page reads: one filtered page of listings plus the counts the filters show.
-- por_area applies every filter except the area itself, so the area chips show what each click would return.
create or replace function public.radar_listings(
  p_area text default null, p_cidade text default null, p_tipo text default null, p_q text default null,
  p_lmia boolean default false, p_offset int default 0, p_limit int default 24)
returns jsonb
language sql stable security definer set search_path = '' as $$
  with q as (
    select nullif(replace(replace(replace(left(btrim(coalesce(p_q, '')), 80), '\', '\\'), '%', '\%'), '_', '\_'), '') pat
  ), base as (
    select l.* from radar.listings l, q
    where (nullif(p_cidade, '') is null or l.cidade = p_cidade)
      and (nullif(p_tipo, '') is null or l.tipo_contrato = p_tipo)
      and (not coalesce(p_lmia, false) or l.lmia_positions > 0)
      and (q.pat is null or (l.titulo || ' ' || l.empresa || ' ' || coalesce(l.resumo, '')) ilike '%' || q.pat || '%')
  ), hit as (
    select * from base where nullif(p_area, '') is null or area = p_area
  )
  select jsonb_build_object(
    'atualizado_em', (select max(finished_at) from radar.listing_runs where status = 'done'),
    'total', (select count(*) from hit),
    'por_area', (select coalesce(jsonb_object_agg(area, n), '{}'::jsonb) from (select area, count(*) n from base group by area) a),
    'cidades', (select coalesce(jsonb_agg(jsonb_build_array(cidade, n) order by n desc, cidade), '[]'::jsonb)
                from (select cidade, count(*) n from radar.listings where cidade <> '' group by cidade order by n desc limit 40) c),
    'fontes', (select coalesce(jsonb_object_agg(fonte, n), '{}'::jsonb) from (select fonte, count(*) n from radar.listings group by fonte) f),
    'vagas', coalesce((
      select jsonb_agg(v order by pub desc, chave) from (
        select jsonb_build_object(
          'id', id, 'titulo', titulo, 'empresa', empresa, 'cidade', cidade, 'area', area, 'resumo', resumo,
          'salario_min', salario_min, 'salario_max', salario_max, 'salario_unidade', salario_unidade, 'moeda', moeda,
          'tipo_contrato', tipo_contrato, 'publicada_em', publicada_em, 'link', link, 'fonte', fonte,
          'fontes_extras', fontes_extras, 'lmia', lmia_positions) v, publicada_em pub, chave
        from hit
        order by publicada_em desc, chave
        offset greatest(coalesce(p_offset, 0), 0)
        limit least(greatest(coalesce(p_limit, 24), 1), 50)) s), '[]'::jsonb))
$$;
revoke all on function public.radar_listings(text, text, text, text, boolean, int, int) from public;
grant execute on function public.radar_listings(text, text, text, text, boolean, int, int) to anon, authenticated;
