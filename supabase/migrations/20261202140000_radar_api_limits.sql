-- Rate limit for the resume agents: per hashed IP per minute, and a global daily cap that bounds the Claude bill.
-- Returns 'ok' (and records the hit), 'ip' or 'day'.
create or replace function radar.api_take(p_ip text, p_per_minute int, p_per_day int) returns text
language plpgsql set search_path = '' as $$
begin
  perform pg_advisory_xact_lock(hashtext('radar_api'));
  if (select count(*) from radar.api_hits where at > now() - interval '1 day') >= p_per_day then return 'day'; end if;
  if (select count(*) from radar.api_hits where ip_hash = p_ip and at > now() - interval '1 minute') >= p_per_minute then
    return 'ip';
  end if;
  insert into radar.api_hits (ip_hash) values (p_ip);
  return 'ok';
end $$;
revoke all on function radar.api_take(text, int, int) from public;

create index if not exists api_hits_at on radar.api_hits (at);
