-- AI team: the squad saved for each gameweek, one row per league and
-- gameweek. The server rewrites the row for the upcoming gameweek until its
-- deadline; after that nothing touches it, so the last save is the frozen
-- squad that gets scored.
--
-- squad is 15 entries of {id, xp} in draft element ids: the XI first, then
-- the bench in the order it comes on.

create table if not exists ai_teams (
  league_id int not null,
  event int not null,
  squad jsonb not null,
  deadline timestamptz,
  saved_at timestamptz default now(),
  primary key (league_id, event)
);
alter table ai_teams add column if not exists deadline timestamptz;

-- RLS on with no policies, same as the other tables: only the service role
-- key (the Express server) can touch it.
alter table ai_teams enable row level security;
grant all on ai_teams to service_role;

-- Keeps the saved squad recent up to the deadline even when nobody opens
-- the tab. The app's address is read from app_config when the job runs, so
-- add it once (replace the address with the production one):
--   insert into app_config (key, value) values
--     ('app_base_url', 'https://<the app>')
--   on conflict (key) do update set value = excluded.value;
create or replace function invoke_ai_snapshot()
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
  select max(deadline) into next_deadline from ai_teams;
  if (next_deadline is null or next_deadline - now() > interval '26 hours' or next_deadline < now())
     and extract(minute from now()) >= 10 then
    return;
  end if;

  perform net.http_get(url := base_url || '/api/ai-team/snapshot');
end;
$$;

-- Idempotent: cron.schedule under the same job name updates the job.
select cron.schedule('ai-team-snapshot', '*/10 * * * *', $$ select invoke_ai_snapshot(); $$);
