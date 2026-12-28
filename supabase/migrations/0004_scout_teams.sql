-- The AI team was renamed to the Scout team. Same table and same rows under
-- the new name, and the scheduled job now calls the renamed route.

alter table if exists ai_teams rename to scout_teams;
alter index if exists ai_teams_pkey rename to scout_teams_pkey;

create or replace function invoke_scout_snapshot()
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  base_url text;
  next_deadline timestamptz;
begin
  select value into base_url from app_config where key = 'app_base_url';
  if base_url is null then
    return; -- not configured yet, do nothing
  end if;

  -- Free agents only change hands between waiver processing and the
  -- deadline, about a day. Outside the last 26 hours before a deadline one
  -- call an hour is plenty; inside it every run goes through, so the squad
  -- frozen at the deadline is at most 10 minutes old.
  select max(deadline) into next_deadline from scout_teams;
  if (next_deadline is null or next_deadline - now() > interval '26 hours' or next_deadline < now())
     and extract(minute from now()) >= 10 then
    return;
  end if;

  perform net.http_get(url := base_url || '/api/scout-team/snapshot');
end;
$$;

-- cron.unschedule raises when the job is not there (a fresh database that
-- never ran 0003 under the old name)
do $$
begin
  perform cron.unschedule('ai-team-snapshot');
exception when others then
  null;
end;
$$;
drop function if exists invoke_ai_snapshot();

select cron.schedule('scout-team-snapshot', '*/10 * * * *', $$ select invoke_scout_snapshot(); $$);
