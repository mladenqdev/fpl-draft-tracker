-- Connect FPL: one row per linked device.
--
-- key_hash is the SHA-256 of a random link key that only the browser holds.
-- sealed is the manager's FPL token set, AES-256-GCM encrypted under a key
-- derived from that link key and the server's FPL_LINK_SECRET, so a row is
-- unreadable without both.

create table if not exists fpl_links (
  key_hash text primary key,
  entry_id int not null,
  sealed text not null,
  created_at timestamptz default now(),
  updated_at timestamptz default now()
);

create index if not exists fpl_links_entry_idx on fpl_links (entry_id);

-- RLS on with no policies, same as the push tables: only the service role
-- key (the Express server) can touch it.
alter table fpl_links enable row level security;

-- Same reason as in 0001: with "Automatically expose new tables" off, the
-- service role needs an explicit grant before PostgREST can read or write.
grant all on fpl_links to service_role;
