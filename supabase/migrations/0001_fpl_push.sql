-- Live push notifikacije za FPL Draft Tracker.
--
-- Tabele:
--   push_subscriptions - jedan red po uredjaju (browseru), vezan za trenutno
--     izabrani entry; server ga upsertuje po endpoint-u.
--   live_snapshot      - prethodne per-player statistike po (league,entry,gw),
--     za diff izmedju poll-ova (stateless edge fn nema memoriju).
--   app_config         - URL funkcije + deljeni secret, citaju samo trigger/cron.
--
-- pg_cron svakih 60s zove edge funkciju fpl-live-poll preko pg_net.

create extension if not exists pg_cron;
create extension if not exists pg_net;

create table if not exists push_subscriptions (
  id uuid primary key default gen_random_uuid(),
  endpoint text unique not null,
  subscription jsonb not null,
  league_id int not null,
  entry_id int not null,
  event_prefs jsonb,
  created_at timestamptz default now(),
  updated_at timestamptz default now()
);
create index if not exists push_subscriptions_entry_idx
  on push_subscriptions (league_id, entry_id);

create table if not exists live_snapshot (
  league_id int not null,
  entry_id int not null,
  gw int not null,
  players jsonb not null default '{}'::jsonb,
  finalized boolean not null default false,
  updated_at timestamptz default now(),
  primary key (league_id, entry_id, gw)
);

create table if not exists app_config (
  key text primary key,
  value text not null
);

-- RLS ukljucen, namerno bez politika: pristup ide iskljucivo preko service role
-- kljuca (Express server + edge funkcija), koji zaobilazi RLS. Anon/authenticated
-- nemaju nikakav pristup ovim tabelama.
alter table push_subscriptions enable row level security;
alter table live_snapshot enable row level security;
alter table app_config enable row level security;

-- Ako je "Automatically expose new tables" iskljucen, service_role treba
-- eksplicitne grantove da bi PostgREST (service key) mogao da cita/pise.
grant all on push_subscriptions to service_role;
grant all on live_snapshot to service_role;
grant all on app_config to service_role;

-- Cron -> edge funkcija. URL i secret se citaju iz app_config u trenutku poziva,
-- pa je ista migracija validna i na lokalu i na produkciji (samo se app_config
-- puni razlicito). POSLE deploya funkcije ubaciti (primer za produkciju):
--   insert into app_config (key, value) values
--     ('push_fn_url', 'https://<ref>.supabase.co/functions/v1/fpl-live-poll'),
--     ('push_fn_secret', '<isti PUSH_FN_SECRET kao u edge secrets>')
--   on conflict (key) do update set value = excluded.value;
create or replace function invoke_live_poll()
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  fn_url text;
  fn_secret text;
begin
  select value into fn_url from app_config where key = 'push_fn_url';
  if fn_url is null then
    return; -- push jos nije konfigurisan, ne radi nista
  end if;
  select value into fn_secret from app_config where key = 'push_fn_secret';

  perform net.http_post(
    url := fn_url,
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'x-push-secret', coalesce(fn_secret, '')
    ),
    body := '{}'::jsonb
  );
end;
$$;

-- Idempotentno: cron.schedule po istom jobname-u azurira postojeci job.
select cron.schedule('fpl-live-poll', '* * * * *', $$ select invoke_live_poll(); $$);
