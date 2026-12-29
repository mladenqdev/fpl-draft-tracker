# Caching

All caching is in-memory via a single `node-cache` instance
(`server/cache.js`). There is no Redis and no persistence — on Vercel each
serverless instance has its own cache, and cold starts begin empty, so hit
rates in production are best-effort rather than guaranteed.

## How it works

- `cache.wrap(key, fn, ttl)` is the only pattern in use: check the cache,
  on miss run `fn`, store the result, return it.
- Two layers: `server/api-client.js` caches raw upstream responses, and a
  few expensive computed endpoints in `server/index.js` additionally cache
  the whole processed response (`league:{id}:monthly`, `:bench`,
  `:predictions`, `:transactions`, `:draft`, `:story`, `players:data:{id}`).
- Upstream responses are validated before caching: the FPL APIs serve an
  HTML "Game Updating" page with HTTP 200 during the yearly reset, and
  `FPLDraftClient._get()` throws on any non-JSON payload so garbage never
  enters the cache.

## Two rules when touching cached code

1. The cache is created with `useClones: false` — callers receive **shared
   references**. Never sort or mutate a cached array/object in place; copy
   first (`[...arr].sort()`).
2. Never `cache.set` a value you haven't validated — a poisoned entry can
   outlive an upstream outage by hours (see TTLs below).

## TTLs

The source of truth is `CACHE_TTL` in `server/cache.js`. Summary of intent:

| Group | Keys | TTL |
|---|---|---|
| Static-ish upstream | `BOOTSTRAP`, `GAMEWEEK_DATES`, `DRAFT_CHOICES` | 24h |
| League data | `LEAGUE_DETAILS`, `TRANSACTIONS_RAW` | 1h |
| Cash (kept short on purpose, see `FEATURES.md` "Tests") | `ENTRY_HISTORY` 5min, `MONTHLY_STATS` 2min | |
| Ownership | `ELEMENT_STATUS` | 15min |
| Live | `LIVE_DATA`, `FIXTURE_STATS`, `ENTRY_EVENT` | 30s |
| Computed features | `SEASON_STORY`, `DRAFT_RECAP` | 1h |
| Heavy computed | `BENCH_POINTS`, `TRANSACTIONS` | 6h |
| Player data | `PLAYER_DATA`, `PREDICTIONS` | 3h |

There is no event-driven invalidation — everything expires by TTL only.
