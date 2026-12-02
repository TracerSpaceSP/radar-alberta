-- Scheduling. Every 2 minutes pg_cron asks the database whether ingest has work (a run is due every 7 hours,
-- or a started run has slices left); only then pg_net calls the Edge Function. Idle hours cost no invocations.

create or replace function radar.kick() returns bigint
language plpgsql security definer set search_path = '' as $$
begin
  if not radar.tick_needed() then return null; end if;
  return net.http_post(
    url := 'https://scmqntgxetacfnyqgwbr.supabase.co/functions/v1/ingest',
    headers := '{"Content-Type": "application/json"}'::jsonb,
    body := '{}'::jsonb,
    timeout_milliseconds := 10000);
end $$;
revoke all on function radar.kick() from public;

select cron.schedule('radar-ingest', '*/2 * * * *', 'select radar.kick()');

-- Housekeeping: pg_cron and pg_net keep a row per call; drop anything older than 7 days, plus old API hits.
select cron.schedule('radar-housekeeping', '17 4 * * *', $$
  delete from cron.job_run_details where end_time < now() - interval '7 days';
  delete from net._http_response where created < now() - interval '7 days';
  delete from radar.api_hits where at < now() - interval '1 day';
$$);
