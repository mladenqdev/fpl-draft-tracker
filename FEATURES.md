# July 2026 Update — Season Recap Features

Detailed notes on the features added in July 2026 (after the 2025/26 season
ended), how they work, and — most importantly — **what must be repeated at the
end of every season** (see the checklist at the bottom).

---

## 1. New API endpoints

All data comes from two upstream APIs. The Draft API endpoints marked *new*
were previously unused by the app; all of them work without authentication.

| App route | Upstream source | Cache TTL |
|---|---|---|
| `GET /api/league/:id/draft` | `draft.premierleague.com/api/draft/{id}/choices` *(new)* + bootstrap | recap 1h, raw choices 24h |
| `GET /api/league/:id/story` | `entry/{id}/history` per manager | 1h (histories also cached 1h) |
| `GET /api/league/:id/transactions` | `draft/league/{id}/transactions` *(new)* + `event/{gw}/live` for all GWs | analysis 6h, raw log 1h |
| `GET /api/players/data` (changed) | `league/{id}/element-status` *(new)* replaces the old N-request name matching | element-status 15min |

Notes:

- **`element-status`** is the authoritative ownership source: one request,
  `owner` = FPL `entry_id` or `null` for every player. The old implementation
  fetched every manager's picks for the current GW and matched players by
  `web_name|team` strings across the two APIs.
- **Pre-existing bug fixed:** `/api/players/data` cached its response under a
  static `'players:data'` key even though the response depends on `league_id`.
  The first caller poisoned the cache for everyone for 3 hours. The key is now
  `players:data:{leagueId|'none'}`.
- `/transactions` is a heavy endpoint (like `/bench`): on a cold cache it
  fetches every gameweek's live data (~38 × 500KB). The per-GW points map
  builder was extracted from `getBenchPoints` into the shared
  `_buildSeasonPointsMap()` in `server/data-processor.js` — both features use
  the same code, and bench output was regression-tested identical.

## 2. Stats tab fixes

- **Player Data cap:** was hard-capped at 5 rendered rows regardless of
  filters; now shows the top 20 (search still searches the full dataset).
- **"Owned by X" chips:** in the *All Players* view every taken player shows
  who owns him (from `element-status` + league entries).
- **Sub-tab loading:** entering the Stats tab used to always fetch Player Data
  even when deep-linking to another sub-tab; dispatch is now centralized in
  `loadStatsSubTabData()` (single insertion point for new sub-tabs).
- **Games tab:** finished gameweeks are cached client-side (`gamesCache`);
  only the current GW refetches.
- **Pull-to-refresh:** removed a leftover `|| true` debug override — PTR is
  active only in the installed PWA again.
- **PWA icons:** both icon files were actually 792×796 with wrong manifest
  declarations; real square 192×192 and 512×512 were generated
  (`static/icons/`), manifest fixed.

## 3. Draft Recap (Stats → Draft)

The full draft board with hindsight, from `draft/{leagueId}/choices`.

- **Board:** 15 rounds × managers grid in draft order, each pick showing the
  player and his season points. Auto-picks are marked 🤖.
- **Value metric:** all drafted players are ranked by season points;
  `value = overall pick number − points rank`. Top 3 positive = 💎 steals,
  top 3 negative = 💀 busts.
- **Important API quirk:** in the choices response `index` is the overall pick
  number (1..45) and `pick` is the pick *within the round* — the metric uses
  `index`. `seconds_to_pick` is `null` for every pick in this league, so no
  timing stats are shown.
- **Mid-season gating:** steals/busts verdicts need a decent sample, so they
  unlock at `HINDSIGHT_MIN_GW = 19` (constant in `server/data-processor.js`).
  Before that the board still renders (with points so far) and a note explains
  when the verdicts unlock. Everything updates weekly until the season ends.

## 4. Season Race (Standings → Race)

Hand-rolled responsive SVG line chart (no libraries) built from each entry's
per-GW history.

- **Two modes:** *Total points* (cumulative race) and *Gap to leader* (leader
  pinned at 0, everyone else's deficit below — the more dramatic view).
- **Interaction:** tap/hover any gameweek column → crosshair + tooltip with
  all managers' values for that GW.
- **Records cards:** highest/lowest single GW, weeks at #1 (ties shared),
  longest GW-win streak (a tie breaks streaks), biggest lead, best month
  (reuses the Monthly computation).
- **Series colors** (`#059669`, `#d97706`, `#7c3aed`) are assigned by league
  entry order, fixed per manager, and were validated for colorblind
  separation and contrast against the dark card surface.

## 5. Transfers (Stats → Transfers)

Every waiver/free-agent move of the season, with hindsight.

- **Feed:** grouped by GW (newest first), ⬆ in / ⬇ out, W/FA badge, denied
  requests dimmed, per-manager filter chips.
- **Hindsight:** for each accepted move, the ownership window is
  `[pickup GW, GW before the same manager drops that player]` (else season
  end). `net_gain = points(player_in) − points(player_out)` over that window.
  From this: best pickups, worst drops (points the dropped player scored
  afterwards), and per-manager total net gain.
- Result codes from the API: `a` accepted, `di`/`do` denied; kinds: `w`
  waiver, `f` free agent.

## 6. Legacy season recap (Standings → Legacy)

Legacy season cards are now **clickable** when a snapshot exists: the card
shows *"View full recap ›"* and opens the full season view (Season Race with
toggle + tooltip, Records, Draft Recap board, Transfers summary) with an
*"‹ All seasons"* back button. Seasons without a snapshot (2024/25) show
*"No detailed data"* and are not clickable.

**Where the data comes from:** a static snapshot file per season in
`static/legacy/<slug>.json`, generated by `scripts/snapshot-season.mjs` from
the app's own endpoints. The frontend render code is shared with the live
tabs — `buildRaceView()`, `buildDraftRecapHtml()` and
`buildTransfersSummaryHtml()` in `static/app.js` accept any season's data.

The 2025/26 snapshot was captured on **2026-07-10** (21KB), just before the
Draft API's July reset would have deleted the season permanently.

---

## ⚠️ END OF SEASON CHECKLIST — repeat every season

The Draft API serves **only the current season**. Every July (when the new
FPL game launches) the previous season's league, histories, transactions and
draft are **wiped and gone forever**. The window to snapshot a season is
roughly **late May (after GW38) to early July**. Do not miss it.

Right after the season ends:

1. Run the app locally: `npm start`
2. Snapshot the season (league id + a slug for the filename):

   ```bash
   node scripts/snapshot-season.mjs <leagueId> 2026-27 http://localhost:5050
   ```

   The first run takes ~10–20s (it pulls live data for all 38 GWs). It writes
   `static/legacy/2026-27.json`.

3. Add the season **at the top** of `LEGACY_SEASONS` in `static/app.js`:

   ```js
   {
     season: "2026/27",
     data: "/static/legacy/2026-27.json",
     podium: [
       { rank: 1, manager: "..." },
       { rank: 2, manager: "..." },
       { rank: 3, manager: "..." },
     ],
   },
   ```

4. Open Standings → Legacy, click the new card, and check that race, draft
   and transfers all render.
5. Commit both files (`static/legacy/*.json` + `static/app.js`) and deploy.

When the **new** season starts in August:

- The league gets a **new league ID** — update `LEAGUE_ID` in
  `server/config.js` (or just enter it in the UI; it's saved to
  localStorage).
- Everything works from GW1 (race, transfers, draft board with
  points-so-far); draft steals/busts unlock automatically at GW19.

---

# July 2026 Update #2 — Live Section Overhaul

Verified against the live Draft API before implementation: draft has **no
captains** (`multiplier` is 1 for all 15 picks, bench included), and after a
GW is finalized the `picks` are **already post-autosub** (the `subs` field
lists the applied swaps) — so finished-GW totals were always correct. The
real problems were elsewhere:

- **Polling lifecycle fixed.** The server now returns
  `live_status: {live, all_finished, next_kickoff, has_fixtures_scheduled}`
  and the client runs a state machine: 30s polls during live games, 2min
  polls in the 45min before kickoff, a one-shot wake-up for later kickoffs,
  and **no polling at all** once everything is finished (or off-season).
  Previously polling only started if a game was already live at load and
  then never stopped. Polling also pauses while the PWA is backgrounded
  (`visibilitychange`) and refreshes immediately on return.
- **Honest error states.** Failed refreshes now flip the indicator to
  "Disconnected" (stale pitch stays visible) and retry every 2 minutes.
  Previously they were silently swallowed and the dot stayed green.
- **No more 500s.** The lineup fetch (`getEntryEvent`) is now cached (30s)
  and guarded — a missing lineup (new GW, off-season, wiped season) returns
  `lineup_available: false` and the UI shows "Lineup not available yet".
- **Rate limits.** The live endpoint has its own generous limiter
  (600/15min) and is exempt from the global 100/15min, which a single open
  Live tab used to exhaust in ~50 minutes. `/api/debug/*` routes are now
  local-dev only.
- **Seasonal-stable team colors.** Jersey-fallback colors are keyed by team
  `short_name` (stable) instead of numeric ids (reshuffled every season —
  the old map still pointed at 2024/25 clubs).
- **Double gameweeks.** A team can now have multiple fixtures per GW:
  opponent label shows both ("MCI (H), LIV (A)"), started/finished flags
  aggregate across them, and provisional bonus is suppressed for teams with
  two started fixtures (aggregate live BPS can't be split per fixture —
  confirmed bonus still shows as each match finalizes).
- **Live autosub projection.** While a GW is in progress, starters whose
  matches finished with 0 minutes are projected out and replaced from the
  bench following FPL rules (bench order, GK-for-GK, legal formation), shown
  with an AUTO badge (the incoming player) and a dimmed OUT card. The total
  matches the final score immediately instead of after FPL processes subs.
  **Acceptance test:** `node scripts/verify-autosubs.mjs` replays all
  38 GWs × 3 managers of 2025/26 (45 gameweeks had official autosubs) from
  the captured fixture `scripts/fixtures/sweep-2025-26.json` — the
  projection reproduces every official substitution and total exactly.

---

# July 2026 Update #3 — Cash & Branding

## Cash column (Standings)

Tracks the league's real-money game. Rules live at the top of
`static/app.js`:

- `CASH_BY_RANK = { 1: 3500, 2: -1500, 3: -2000 }` — every **completed**
  month (an in-progress month shows "–" and pays nothing)
- `BIG_CASH_BY_RANK = { 1: 20000, 2: -8000, 3: -12000 }` — twice per
  season: the standings **after GW19** (`MID_SEASON_GW`) and the **final
  standings** (the season-end pot is the final table, not GW20–38 in
  isolation)

The Monthly tab shows each month's payout; the Season tab's Cash column is
`computeSeasonCash()` — the sum of all completed months plus both big pots.
Everything is computed client-side from `monthlyData`; there is no server
endpoint and nothing is stored.

## Branding

New app icon (flat clipboard/draft-board, FPL purple `#37003c` + mint
`#00ff87`, gold clip): `static/icons/icon.svg` master, PNGs at 512/192,
`apple-touch-icon.png` (180), simplified `icon-favicon.svg` + 64px
`favicon.png` for tabs. Manifest ships both `purpose: any` and
`purpose: maskable` entries — full-bleed background, safe-zone-compliant,
so Android no longer letterboxes the icon on white. App renamed
**FPL Draft Tracker** everywhere (title, header, manifest, iOS label).

---

# August 2026 — Pre-season hardening (for 2026/27)

- **"Game Updating" guard**: `FPLDraftClient._get()` rejects non-JSON
  upstream payloads, so the yearly-reset HTML page (served with HTTP 200)
  throws a clear error instead of rendering "Unknown League" / GW 1 — and
  never enters the cache.
- **Preseason GW**: `getCurrentGameweek()` returns 0 while
  `game.current_event` is null (before the first deadline), so nothing
  counts as "played" and no cash can settle early.
- **Jerseys re-keyed by short_name** (`static/jerseys/ARS.webp`,
  `NEW-gk.webp`, …) — numeric team ids reshuffle every season and had the
  crests pointing at the wrong clubs. Missing files (newly promoted clubs)
  fall back to the colored SVG shirt. LEE outfield remains the lone PNG.
- **`LEAGUE_ID` env var** override (`server/config.js`) — point the app at
  the new season's league without a code change.
- **Predictions matching** now keys by `web_name|team` (was name-only,
  which collided for players sharing a name).
- Cleanups: captain/vice badges removed (draft has no captains),
  `has_fixtures` duplicate key dropped (`live_status` is the API), dead CSS
  purged, service worker reloads the page once after a new deploy takes
  over (previously users kept the stale shell for one extra visit).

---

# August 2026 — Assets + pre-season empty states

## Badges and jerseys keyed by short_name

`static/badges/` was still keyed by the numeric team id, so after the yearly
id reshuffle Ipswich wore Liverpool's crest, Coventry wore Chelsea's, and so
on. Both badges and jerseys are now `{SHORT_NAME}.svg` / `.webp`, matching
`TEAM_COLORS`. COV, HUL and IPS assets were downloaded and committed.

Recipe for future promotions (keyed by the club's permanent FPL `code` from
`teams[].code`, which — unlike the id — never changes) lives in
`SEASON-START.md` §4.

While re-keying, four clubs turned out to be rotated in the *old* numeric
mapping too (BHA/BOU/BRE/BUR): the FPL id order is not strictly alphabetical.
Verified visually club-by-club, all 20 correct.

## Pre-season empty states

Before GW1 the upstream `total_points` on every element still holds **last
season's** figures, and the league endpoints return series with no gameweeks.
Three tabs rendered that as if it were real data:

- **Race** — `series` was non-empty (3 managers) while `gws` was `[]`, so the
  old guard passed and drew a full-height chart with no lines. Now gated on
  `gws.length`.
- **Bench Pts** — rendered three all-zero rows. Now gated on `current_gw`.
- **Draft** — the worst of the three: "Best draft: 2188 pts" and the per-pick
  points were last season's totals. The board still renders (it is real), but
  points are hidden and the summary card reads "Draft complete — points,
  steals and busts appear once GW1 has been played". Gated on
  `draftData.current_gw > 0`, which the Legacy snapshots satisfy (38), so the
  shared `buildDraftRecapHtml()` is unaffected there.

All three unlock by themselves once GW1 is processed — no follow-up change.

---

# August 2026 — Guest league support

The app can now track any draft league, not just ours (motivated by Uroš's
second league). The server was already fully parameterized by league id;
what changed is the client's relationship to the configured league.

## Home vs guest leagues

- The server-configured league (`server/config.js`, currently 390) is the
  **home** league — a default, no longer an override. `/api/config` returns
  `home_league_id` + `home_league_name` (fetched via the cached league
  details call).
- League-specific features are **home-only**, driven by a
  `body.guest-league` class: the Cash column (Season + Monthly — our money
  agreement assumes exactly 3 managers) and the Legacy sub-tab (our
  history). Deep-linking `#standings/legacy` in a guest league bounces to
  Season.
- Everything else (standings, monthly, race, stats, live, autosubs) works
  for any league of any size. `RACE_COLORS` grew to 8 distinct colors
  (draft leagues cap at 8 managers).

## First-visit chooser + league switcher

- Empty `localStorage` → an "Enter your league ID" card; the rest of the UI
  stays hidden until a league is loaded (`body.choosing-league`). The home
  league is **never advertised anywhere** — regulars already carry
  `fpl_league_id` in localStorage from prior use (on a fresh device they
  type 390 once). `localStorage` WINS over the server default, so everyone
  lands in their own league on every visit.
- Header shows **league chips** once 2+ leagues are known — built strictly
  from leagues loaded on that device (`fpl_recent_leagues`, last 4, real
  names), home pinned first when present. One tap switches; every
  non-active chip has an × to forget the league; cash/legacy appear and
  disappear with the league.

---

# August 2026 — Live push notifications (Supabase)

Real background push while the app is closed: match events for the team
selected in the Live dropdown. Vercel is stateless, so the scheduler, the
state and the sending all live on a **dedicated Supabase project**
(`fpl-draft-tracker`, ref `kofmrilwqiblsjpcwnum`) — note: on the
**mladjosq@gmail.com** account, NOT the mladenqdev account the CLI is
usually logged into (`supabase login` as mladjosq before any deploy).

## Pipeline

```
pg_cron (every 60s) → edge fn fpl-live-poll
  → GET {APP}/api/league/{league}/live/{entry}   (our processed payload)
  → diff vs live_snapshot (Postgres)             (stateless fn needs memory)
  → detectLiveEvents() → web-push to every subscription of that entry
```

- `supabase/migrations/0001_fpl_push.sql` — `push_subscriptions` (one row
  per device, upserted by endpoint), `live_snapshot` (per league+entry+gw),
  `app_config` (`push_fn_url`/`push_fn_secret` read by the cron function).
  RLS on with **no policies** — service-role only.
- `supabase/functions/fpl-live-poll/index.ts` — Deno, `npm:web-push`
  (pattern copied from trojstvo). Skips when no fixtures / idle between
  games; one **seed** pass (store, don't notify) per entry+gw; one final
  pass when `all_finished` (clean sheets, then `finalized=true`). Sends
  with `urgency: high`, TTL 900; dead subscriptions (404/410) are deleted.
- Express: `POST/DELETE /api/push/subscribe` (axios → Supabase REST with
  the service key; browser never talks to Supabase), VAPID public key via
  `/api/config`. Env on Vercel: `SUPABASE_URL`,
  `SUPABASE_SERVICE_ROLE_KEY`. Edge secrets: VAPID pair, `PUSH_FN_SECRET`,
  `APP_BASE_URL`. VAPID private key lives in `~/fpl-vapid-private.txt`.

## Event catalog

Fires only on counter **increases** (stat corrections are swallowed):
goal, assist, penalty save/miss, own goal, cards, save-points milestone
(every 3 saves), defensive-contribution threshold (DEF ≥10, MID/FWD ≥12),
clean sheet (end of match only, GK/DEF). Team-level events are grouped
into ONE notification per club: **clean sheet gone** (first goal conceded
while a GK/DEF is playing) and every further −1 (2nd, 4th goal). Bonus is
deliberately not notified (provisional BPS flickers). Stable `tag` per
event + `renotify` dedupes resends.

## Client

- Bell in the Live header: off / on (green) / permission-denied states,
  `fpl_live_notify` in localStorage. Subscription **follows the dropdown**
  — switching teams re-binds this device's row (each device independent).
- SW is registered at **root scope** (`/sw.js`, an Express route — a SW
  under `/static/` can never control the page, which silently breaks
  updates and `.ready`). Old `/static/` registrations are unregistered on
  load; `ensurePushSubscription()` silently re-subscribes when the
  registration changed (scope migration, PWA reinstall) — permission
  already granted, so no prompt.
- Notification tap: SW posts `open-live` to an open window (fragment
  navigation would not fire `popstate`), or opens `/#live`.
- Android status-bar icon = `static/icons/badge.png`, a **solid white
  silhouette with alpha** (Android renders alpha only; color icons become
  a white square). Verify any badge change with the 24px-downscale
  preview before shipping. Full-color icon shows in the shade; iOS uses
  the app icon.

## Ops notes

- FPL API lags the real match by 2–5 min; cron adds up to 1 more.
- The minute-cron also keeps the free Supabase project from pausing.
- iOS requires the PWA installed on the Home Screen (16.4+).
- Test manually: plant a doctored `live_snapshot` row (e.g. goals−1), then
  `curl -X POST {SUPABASE}/functions/v1/fpl-live-poll -H "x-push-secret: …"`
  — next cron pass self-heals the snapshot.
