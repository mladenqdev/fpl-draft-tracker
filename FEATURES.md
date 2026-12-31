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

## 4. Season Race (Standings → Season)

Hand-rolled responsive SVG line chart (no libraries) built from each entry's
per-GW history.

- **Placement, modes and interaction** changed in December 2026, see
  "The Race moves under the season table" near the end of this file.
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
tabs — `RaceChart`, `buildDraftRecapHtml()` and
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

**Tie-breaker (agreed Nov 2026):** equal points go to whoever scored more in
the period's **last GW**; if that is level too, the GW before it, and so on.
Monthly ties are ordered server-side in `getMonthlyPoints()` (sets `rank`);
the GW19 and season-end pots apply the same rule inside `computeSeasonCash()`.

**Manual overrides:** `MONTH_CASH_OVERRIDES` (top of `static/app.js`, keyed by
`month_key` then entry id) replaces the rank-based payout for a month, home
league only. Used once so far: **October 2026** ended 185–185 between Mladen
and Aleksandar before any tie-breaker existed, so the league agreed to split
it: Mladen +1000, Aleksandar +1000, Uroš −2000.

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

---

# December 2026 release: scope and review notes

One release carries two features, both written in December 2026 and both
described in full in the two sections below. This section is the map for
anyone reviewing the diff.

## What it is meant to change

1. **Connect FPL** (new): a manager links their real FPL Draft account on
   their own device, then sets the lineup (Live > Pick team) and manages
   waiver claims or signs free agents (Live > Waivers) from the tracker. Home
   league only.
2. **The Race** (changed): the Race sub-tab is removed and its chart, restyled
   and rebuilt as one component, sits under the Season standings table. The
   Legacy recap uses the same component.

## What it is meant NOT to change

- Standings, Monthly tables, cash computation, Games, Stats tabs, the Live
  view itself, push notifications, guest league behaviour, the Legacy data.
- No new npm dependency, no build step.
- `supabaseRest` only moved from `server/index.js` to `server/supabase.js` so
  the link store can share it; push routes should behave exactly as before.
- The tie-breaker and October override paragraphs in this file's diff
  document code that is already committed (`a00e18f`); they are not part of
  this release's behaviour.

## Where each part lives

| File | Part of | What |
| --- | --- | --- |
| `server/fpl-link.js` (new) | Connect FPL | OAuth code exchange, encrypted token store, refresh, team/waiver/free agent routes |
| `server/supabase.js` (new) | Connect FPL | `supabaseRest`, moved out of `server/index.js` |
| `supabase/migrations/0002_fpl_links.sql` (new) | Connect FPL | `fpl_links` table, RLS on, no policies |
| `server/index.js` | Connect FPL | mounts `/api/fpl`, adds `fpl_link` to `/api/config`, drops the moved helper |
| `server/config.js` | Connect FPL | `FPL_LINK_SECRET` |
| `.gitignore` | Connect FPL | `.fpl-link.local.json` |
| `static/app.js` | both | `fpl*` methods and Live sub-tabs; `RaceChart` class replacing the old race methods and `RACE_GEOM`; "race" removed from both sub-tab allowlists |
| `static/styles.css` | both | `.fpl-*` block; rewritten race section |
| `templates/index.html` | both | Live sub-tabs and `#fplSection`; Race sub-tab removed, race and records cards under the season table |
| `static/sw.js` | both | cache name `fpl-draft-v9` to `fpl-draft-v10` |
| `SEASON-START.md` | The Race | one table row that named the Race tab |

## How it was checked

- `node --check` on every changed JS file.
- Connect FPL server: two scripted suites against a fake FPL upstream (73
  checks: connect, refresh, rotation, two instances racing for one refresh
  with a fast and with a slow winner, team save validation, waivers,
  processed claims, free agents, saves that FPL echoes but does not apply,
  a passed deadline, error paths, no plaintext token in the store). Browser
  end-to-end against the real frontend and server code with only the
  authenticated FPL calls faked (16 checks).
- Connect FPL with a real account, local server, desktop browser: connect,
  team read, one real lineup change, real waiver changes.
- The Race: 103 scripted checks in emulated Chrome at 320, 412 and 1280 px
  (no horizontal overflow, no page errors, old `#standings/race` link, tooltip
  bounds, listener cleanup, pre-season, load error, single gameweek, 8
  manager league). That run predates three later edits, each re-checked only
  by a short script at 412 and 1280 px: the monthly chart was removed, the
  records grid went to two columns on phones, the palette grew to 16.
- After the second review (see below): 13 more browser checks at 412 px
  (processed claims, status line, back and forward between the Live segments,
  retry before a link is dropped, Legacy highlight, axis spacing, chart
  cleanup).
- The test scripts live outside the repo and are not part of the diff.

## Second review, Dec 24

A second agent reviewed the whole diff before release. Everything it found
was in the new code, and all of it was addressed the same day:

- **Stale game state:** the link read `/api/game` through the 24 hour cache,
  so free agency would have opened up to a day late and stayed open after
  the deadline. It now uses the 30 second `getGameStatus()`, and the
  deadline is also checked against the clock.
- **Missing grant:** `0002_fpl_links.sql` now grants the table to
  `service_role`, like `0001` does for the push tables.
- **Storage errors blamed on FPL:** Supabase failures now answer 503
  `storage` with their own message and log Supabase's reason. Connect probes
  storage before it spends the one-time login code.
- **Refresh race:** a refused refresh waits 800 ms for a parallel winner
  before giving up, deletes the row only if nobody rewrote it, and a
  successful refresh retries its write. The browser asks once more before it
  drops a link.
- **Processed waivers:** claims with a result other than pending are listed
  as "This week's waivers" with their outcome instead of as open claims.
- **Read-back:** team saves and signings now re-read the team from FPL
  instead of trusting the answer to the write. A signing also clears the
  Transfers cache and the browser's Player Data and Transfers copies.
- **Race chart cleanup:** a Legacy recap and a league switch now release the
  previous chart; the Legacy highlight follows the podium, not raw points.
- **Smaller:** status line on Waivers comes from its own response (one call
  less), back and forward between the Live segments no longer restart the
  Live tab, a guest league resets `#live/pick`, wide axis numbers get room,
  the Connect button keeps focus, the local dev store is written atomically
  and never overwritten when it cannot be read.
- **Rate limits:** `/story` has its own limiter (it now loads with every
  visit to Standings), connect has 10 per 15 minutes, FPL writes 40 per 15
  minutes. Not changed: Express still runs without `trust proxy`, so on
  Vercel all limiters may count the proxy's address rather than the
  visitor's. That predates this release.

## Known gaps at release time

- ~~The Supabase store path has never run against the real table.~~ Done on
  Dec 24: the migration and `FPL_LINK_SECRET` went in, and the first
  production connect, from a phone in the installed PWA, worked. The FPL
  login link opened in an in-app browser instead of the phone's real
  browser; the manager got through with its "open in browser" option.
- **Login lifetime is unmeasured.** The first real login ended after about 14
  hours. Managers may have to reconnect daily until the cause is known.
- ~~Never run on a real phone, in Safari, or inside the installed PWA.~~
  Done on Dec 24 in the installed PWA on a Pixel and on an iPhone 13.
- A real free agent signing has never been done.
- Every authenticated `/api/fpl` answer, and some of its error answers, still
  carries `diagnostics`: token claim names and lifetimes (never token
  values), key names of FPL's answers, and on `/transactions` the public
  `/api/game` payload. The browser logs them with
  `console.info('[fpl-link]', ...)`. Kept on purpose while the login lifetime
  is being measured.
- What FPL returns in a manager's waiver list after processing was taken from
  the official site's code (result `p` pending, `a` accepted), not observed.

---

# December 2026: Connect FPL, pick team and waivers from the tracker

**Status: built and tested locally, about to ship.** Confirmed with a real
account on Dec 22: login, team read, a team change and waiver changes. Open
problem: the login did not survive the night (see "Still to verify").

**It ships switched off.** Production shows nothing of this feature until
`FPL_LINK_SECRET` is set on Vercel, so the release can go out first and the
feature can be turned on afterwards (see the deploy checklist).

Home league only. In the Live tab a segmented control appears
(`Live | Pick team | Waivers`, deep links `#live/pick` and `#live/waivers`)
as soon as the league has loaded.

Pick team and Waivers belong to the FPL account connected on that device,
not to the team shown in the Live dropdown: `getFplEntryId()` picks the
league entry that has a stored link key (`fpl_link_<entry>`). The dropdown
only drives the Live segment. Before a connect, the starred or selected
team is merely the server's first guess when it looks for the login's team.

Each card on Pick team shows the player's opponent in the gameweek being
picked ("TOT (A)", two in a double, "-" in a blank), in the same form as
the Live tab. The club is already on the jersey. If the fixture list
cannot be loaded the card falls back to the club's short name.

Each card also shows the player's expected points for that gameweek (FPL's
own `ep_next` from the main game, matched by player `code`), and the badge
on the pitch shows the starting XI's total next to the formation. The total
follows unsaved swaps, so a swap shows at once whether it raises it.

**Player card from Pick team (Dec 29).** A tap on a tile is taken by the
swap, so the player card opens another way: a right click with a mouse (or
the keyboard's menu key), a finger held down for half a second on a touch
screen. No device detection is involved: `setupFplPickCardHold` listens for
`contextmenu` (mouse, keyboard, and Android's own long press) and runs its
own 500 ms timer on non-mouse `pointerdown` (iOS sends no `contextmenu` for
a long press). The timer stops when the finger lifts, moves more than
10 px or the browser takes the touch over for scrolling. The click that
lifting the finger may still send is dropped once, so it neither starts a
swap nor closes the card that has just opened under the finger. For the
same reason the browser's own long press is dropped until that touch is
over: the card opens under a finger that is still down, and without this
Chrome selected a word of the card and showed its menu on top (seen on
Dec 30). While it lasts `<html>` carries `fpl-touch-held`, which switches
text selection off. The tiles themselves are always `user-select: none`
and `-webkit-touch-callout: none`, so holding one shows no image menu. The hint under the bench says
"Hold for details" where the main pointer is coarse and "Right click for
details" elsewhere. Not checked on a real iPhone or Android phone: tested
with Chrome's touch emulation only.

## How the link works

Unofficial: it rides the Premier League's own OAuth login as the official
Draft web app, a public PKCE client with no secret. Nothing here is a
documented API and it can break whenever FPL changes its login.

1. The browser makes a PKCE verifier (`fpl_pkce` in localStorage) and opens
   `account.premierleague.com/as/authorize` with the Draft app's client id,
   `redirect_uri=https://draft.premierleague.com/` and
   `response_mode=fragment`.
2. A logged-in user lands on `draft.premierleague.com/#code=...`; the
   official site ignores the fragment, so the code sits in the address bar.
   The user copies the address and pastes it back (valid for about a minute).
3. `POST /api/fpl/connect` exchanges the code at `/as/token`, finds which
   league entry the login owns (FPL only answers `my-team` for your own
   entry), stores the tokens and returns an opaque key kept in localStorage
   as `fpl_link_<entryId>`.
4. Every later call sends that key; the server calls the Draft API with
   `X-API-Authorization: Bearer <access token>`. Access tokens last 60
   minutes and are refreshed with the refresh token when under 90 seconds.

Tokens never reach the browser. They are stored AES-256-GCM encrypted under
a key derived from **both** `FPL_LINK_SECRET` and the browser's link key, so
a database leak or the server secret alone cannot read them. Each device
gets its own link (own key, own token chain).

## Routes (`server/fpl-link.js`, mounted at `/api/fpl`)

| Route | Does |
| --- | --- |
| `POST /connect` | code exchange, entry discovery, stores the link |
| `POST /team` | the team set on FPL for the next gameweek |
| `POST /team/save` | saves XI + bench order; server assigns positions |
| `POST /transactions` | mode, waiver order, pending claims, squad |
| `POST /waivers/save` | replaces the whole claim list, in priority order |
| `POST /free-agent` | signs a free agent immediately (free agency only) |
| `GET /free-agents/:leagueId` | unowned players FPL marks available, without those who left the league (draft element ids) |
| `POST /disconnect` | deletes the stored link |

Every write is validated before it is sent (formation from
`bootstrap-static` `settings.squad`, like-for-like swaps, squad membership)
and **read back afterwards** with a separate GET: if FPL accepts the write
(200, or 201 when it created rows, seen on a gameweek's first claim) but the
team, claim list or squad does not match what was sent, the route fails
loudly instead of reporting success. Mode is `waivers` until
`game.waivers_processed` turns true, then `free_agency` until the deadline;
`closed` while FPL is processing or once the deadline has passed by the
clock. Game state comes from `getGameStatus()` (30 second cache), which fails
when FPL does not answer instead of falling back to the last good state.

## Storage

- **Deployed:** Supabase table `fpl_links` (migration
  `supabase/migrations/0002_fpl_links.sql`, RLS on, service role only).
  Needs `FPL_LINK_SECRET` (32+ characters) on Vercel next to the existing
  Supabase env vars; without it `/api/config` reports
  `fpl_link.enabled: false` and the UI never shows.
- **Local dev:** `.fpl-link.local.json` in the repo root (gitignored, mode
  600), holding a generated dev secret, the encrypted links and the `events`
  history. Delete the file to forget every local link. Anything that runs the
  server code for a test must set `FPL_LINK_STORE_FILE` to a scratch path, so
  it never touches that file (a test once left fake rows next to a real
  link).

## Deploy checklist (not done yet)

The release itself can deploy first: without `FPL_LINK_SECRET` Connect FPL
stays hidden and its routes answer 503. To turn it on, keep this order:

1. Run migration `0002_fpl_links.sql` on the push Supabase project
   (mladjosq account). Always before step 2: with the secret set and no
   table, the Connect UI shows and every call fails.
2. Add `FPL_LINK_SECRET` on Vercel (`openssl rand -base64 48`). Changing it
   later invalidates every stored link.
3. Redeploy. An environment variable only reaches a new deployment.
   `static/sw.js` cache is already bumped to `fpl-draft-v10`.
4. Connect once on a phone in the installed PWA and check that the team
   loads. This is the first run of the Supabase store and of the phone flow.
5. Each manager connects on their own phone.

## Still to verify with a real account

- **How long a login lasts.** The first real link died after roughly 14
  hours: FPL refused the refresh token (`invalid_grant`) the next morning,
  and the manager had not opened the official site or app in between.
  The login service is PingOne, whose docs say a refresh token is tied to
  the user's sign-on session (it dies when that session expires or is
  signed off), that an exchange marks the session active without extending
  its maximum duration, and that with rotation each refresh token works
  once (a reused one is revoked together with its descendants). The Premier
  League's own session and token settings are not public, so the real limit
  has to be measured. The refresh token itself is a JWT that claims 180
  days (seen on the Dec 24 connect), so the token's own expiry is not what
  ended the first login; the sign-on session behind it is the suspect, and
  the 180-day date is deliberately not shown in the UI. In local dev the
  server keeps a history in `.fpl-link.local.json` under `events` (connect, refresh, ended,
  disconnect; times, token lifetimes and FPL's stated reason, never
  tokens). A few natural logouts there show whether the limit is counted
  from the connect (fixed) or from the last refresh (idle). A keep-alive
  refresh only helps in the idle case, and it cannot run on the server as
  designed, because the stored tokens open only with the browser's key.
  Second measurement (local dev, Dec 24): connected 11:45 UTC, never
  refreshed, and the first refresh attempt at 22:22 UTC (10.6 hours later)
  was refused with "Refresh token does not exist". In between, the same
  account logged in twice more (production, on two phones). So either a
  token left unused for some hours is removed, or a new login removes the
  previous login's token.
  Third data point (production, Dec 25): a phone connected on Dec 24 in the
  installed PWA loaded the team the next day after a night unused, and
  after two later logins of the same account elsewhere. So a refresh does
  work, a night of idleness does not end a login, and a login on another
  device does not end it either. That leaves the Dec 24 desktop ending
  unexplained; something in that desktop browser (the official site open
  in it, for one) is the remaining suspect, unproven.
- **Lost refreshes.** Since refresh tokens may be single-use, a refresh
  first checks whether the stored tokens are newer than the ones in hand. A
  refused refresh re-reads the store, waits 800 ms and reads again before
  dropping the link, and then deletes only the version it loaded, so a
  second instance that loses the race adopts the winner's tokens. This
  narrows the race, it cannot close it: if FPL revokes the whole token
  family on a replay, the adopted tokens stop working at their next refresh.
  A refresh whose answer is lost on the way (timeout after FPL already
  rotated) still ends the login; nothing on our side can recover that.
- A real free agent signing (only possible between waiver processing and
  the deadline).
- ~~The login flow inside the installed iOS PWA.~~ Checked on Dec 24 on an
  iPhone 13 and a Pixel: both open the FPL links in an in-app browser, not
  the phone's real one. The connect still works: on the iPhone that view
  has a Share button that copies the address, on Android the manager opened
  the page in the real browser from the menu and copied it there. Step 2 of
  the panel shows the matching hint per platform (user agent check). No
  confirmed way was found to force the real browser from an installed PWA.
- Disconnect only deletes our copy; it does not revoke the token at the
  Premier League (unknown whether revoking would also log out the official
  site).

---

# December 2026: Scout team (Live > Scout team)

A fourth segment in the Live tab, modelled on pldrafthelper's "Robot's
team". Every gameweek the Scout fields the best XI it can from the players
nobody in the league owns, so each manager can see whether the waiver wire
alone would have beaten them, and who is worth picking up. It needs no
connected FPL account. Home league only.

- **Picking (`server/scout-team.js`):** from the free agents (unowned, FPL
  status available) it takes the best 2 goalkeepers, 5 defenders, 5
  midfielders and 3 forwards by expected points, then tries every legal
  formation and keeps the XI with the highest total. The bench is the
  goalkeeper first, then by expected points. Ties go to season points, then
  id, so the same pool always gives the same team.
- **Expected points** are FPL's own `ep_next` (matched by player `code`),
  not a model of ours. The reference site uses its own model and adds a
  "bench cover" estimate from play probabilities; neither exists here.
- **Managers' numbers before the deadline** are each manager's best
  possible XI from their own squad by the same expected points, not the
  lineup they saved (other managers' lineups are hidden until the deadline).
- **Freezing:** while the next deadline has not passed, the current squad is
  saved on every view and by a scheduler (`GET /api/scout-team/snapshot`):
  once an hour normally, every 10 minutes in the last 26 hours before a
  deadline, which is when free agents can actually change hands. The job
  reads the deadline from the saved row itself. After the deadline nothing rewrites that
  row, so the last save is the team that gets scored.
- **Scoring:** a frozen squad is scored from the gameweek's live data with
  the same autosub code as the managers' teams (`_projectAutosubs`), and
  compared with the managers' gameweek points from their entry history.
  "Man vs Scout" totals only count settled gameweeks. It is one table for
  the season, shown under whichever gameweek is selected, so its title says
  "Season" and carries the gameweeks it adds up ("GW18-19").
- **Storage:** Supabase table `scout_teams` (migrations `0003_ai_teams.sql` and
  `0004_scout_teams.sql`; it started as the "AI team" and was renamed) in
  production, the gitignored `.scout-teams.local.json` in local dev
  (`SCOUT_TEAM_STORE_FILE` overrides the path; tests must set it). Local runs
  never write to Supabase.
- **History starts with the first deadline after this was deployed.** Earlier
  gameweeks cannot be rebuilt faithfully: FPL does not keep past expected
  points.

**To turn the history on (once):** run `0003_ai_teams.sql` and then
`0004_scout_teams.sql` on the mladjosq
Supabase project, then add the app's production address to `app_config`
under `app_base_url` (the statement is in the migration's comments). Until
then the tab works for the next gameweek, but nothing is saved or scored.
Without the scheduler row the squad is still saved whenever someone opens
the tab before a deadline, only less reliably close to it.

---

# December 2026: player card in the waiver picker

Tapping a player in the Waivers picker opens a card instead of choosing
them straight away; "Choose <name>" in the card continues the claim. The
chosen incoming player opens the same card without the button.

- **Card content:** next 5 fixtures coloured by difficulty, numbers per
  game played (minutes, points, and by position xG / xA / xGI, defensive
  contributions, saves, xGC), season starts out of team games, how often a
  defender reached the 10 defensive contributions that score, and the last
  5 matches with minutes and points.
- **Data:** `GET /api/player/:elementId/card` (`getPlayerCard` in
  data-processor), built from the Draft API's `element-summary/{id}`
  (match log and fixtures with difficulty, 15 minute cache). Per game means
  per appearance. The route has its own rate limit (150 / 15 min) and does
  not count against the global one.
- **EP:** the Draft API leaves `ep_next` empty, so the card and the picker's
  EP column take it from the main game, matched by the permanent player
  `code` (`getEpNextByCode`). Before this the picker showed 0.0 for everyone.
- **Frontend:** the card reuses the Live tab's `#playerModal`
  (`.player-modal.is-card`). That modal now locks page scroll, keeps focus
  inside, closes on browser back and blocks pull-to-refresh while open, for
  the Live tab as well. Cards are cached in memory per session
  (`playerCardCache`, cleared in `loadLeague`).
- Not checked by touch on a real phone: the scroll lock and the
  pull-to-refresh guard. The free agency "Sign" path from the card uses the
  same code as waivers but was not exercised.

**Player photos (Dec 28).** Live, Pick team, the waiver lists, the player
card and the Live modal show the player's photo, loaded straight from the
Premier League's image server by the permanent player `code`
(`resources.premierleague.com/premierleague25/photos/players/110x140/{code}.png`,
`40x40` in lists; `renderPlayerPhoto`). The club jersey stays in the markup
behind the photo and takes over when a photo is missing; codes that failed
are remembered for the session so the Live refresh does not ask again. The
service worker leaves that host alone. A pitch of 15 photos is about 1.5 MB
on first load. If the Premier League moves the path, every photo falls back
to the jersey at once. Expected points are labelled xP everywhere.

Also in this change: on Live pitch cards the bonus badge and the AUTO / OUT
badges are drawn above the availability bar, and AUTO / OUT move to the top
left when the card has a bonus badge.

---

# December 2026: The Race moves under the season table

The Race sub-tab is gone. Its chart now sits below the standings table on
Standings > Season, with the records in their own card under it. Old
`#standings/race` links open Season.

- **One component:** the `RaceChart` class in `static/app.js` draws the season
  and Legacy charts from `{gws, series}`. It sizes the SVG to the real
  container width, so text keeps its size and gameweek labels thin out on
  phones.
- **Two modes:** *Behind the leader* (default) and *Place*. Equal points share
  the better place.
- **Highlight:** one team is drawn in the accent green. Default is the
  device's own team (`fpl_default_team`), otherwise the leader; in Legacy the
  champion from that season's podium. The chips below the chart switch it.
- **Season only:** the Monthly tab has no chart. A per-month chart was built
  and dropped the same day, a handful of gameweeks said nothing the table did
  not.
- **Colors:** `RACE_COLORS` holds 16 colors, handed out by entry id order, so
  a manager keeps the same color everywhere and nothing repeats up to 16
  managers. The second eight are a lighter tier; badges on light fills switch
  to dark initials. Sixteen colors cannot all be told apart by color alone
  (the palette validator confirms it), the initials badges and chips carry
  identity.
- **Cleanup rule:** call `destroyRaceCharts(container)` before replacing markup
  that holds a chart, since each chart owns a document listener and a
  ResizeObserver.

---

# Tests

Two suites, no dependency, no network, no reliance on the machine's date:

- `npm test`: 1214 tests in `tests/*.test.mjs` on Node's built-in runner, then
  `scripts/verify-autosubs.mjs`, which replays last season's substitutions and
  must print ALL MATCH. About 6 seconds. Server code runs against a faked FPL,
  `static/app.js` unchanged in `node:vm` on a small fake DOM, the service
  worker and the push edge function in `node:vm`.
- `npm run test:browser`: 136 tests in `tests/browser/` that drive the
  installed Chrome. The real Express app runs in-process behind a made-up FPL
  (a generated season, 3 managers, 17 gameweeks). About 37 seconds. Never run
  two copies at the same time.

Both need Node 22 or newer. The app itself runs on older versions, but the
runner flags, type stripping and the WebSocket client do not. The browser suite
also needs Chrome or Chromium in the usual place or in `CHROME_PATH`. Without
it every browser test is reported as skipped and "BROWSER TESTS SKIPPED" goes
to stderr; the exit code is still 0, so read the output.

A test that never ends fails instead of hanging the run: `npm test` allows 30
seconds per test and exits even if something was left open
(`--test-timeout=30000 --test-force-exit`), browser tests have 60 seconds each.

## The rule

Every change ships with tests: a new feature with tests for its behaviour, a
bug fix with a test that fails without the fix. If something cannot be tested
with what the repo has, say so in the change's notes instead of leaving it
silent. Both suites must pass before a commit.

A bug that is found but not fixed at once goes in as a `{ todo: true }` test
that asserts the CORRECT behaviour, with a comment saying what is wrong. Such
tests are printed but do not fail the run. When the bug is fixed, remove the
mark. There are none at the moment; `grep -rn "todo" tests` finds them.

## How the pieces work (for whoever adds tests)

- **Guards.** The npm scripts load `tests/helpers/env.mjs` and
  `helpers/network.mjs` before every test file with `--import`, so a file that
  forgets them is guarded too. The first removes this machine's settings and
  points both local stores at a temp dir. The second answers axios from a fake,
  refuses every other connection and every port except a free local one, and
  fails the test a stray request happened in. Always run tests through npm.
- **Server code** is loaded only with `importServer` from `env.mjs`.
  `server/index.js` does not listen when `VERCEL=1`, and that also switches the
  rate limiters on. `helpers/server-app.mjs` starts the whole app over HTTP in
  front of a small league.
- **FPL's bad days** are in `helpers/server-upstream.mjs`: `down` (503),
  `updating` (the HTML page), `missing` (404) and `hanging` (no answer at all;
  advance the clock and call `giveUp()`).
- **The clock.** `helpers/clock.mjs` replaces `Date` and can be moved, which
  also expires the cache. It does not move timers. The app's own fake clock in
  `helpers/app.mjs` moves both.
- **Golden data.** `static/legacy/2025-26.json` and
  `scripts/fixtures/sweep-2025-26.json` are replayed through the processor and
  compared with the stored season: story, draft, transactions, bench and all
  114 entry-gameweeks of live scoring. Real are the lineups, minutes, points,
  official substitutions and which clubs had no match or two (read out of the
  minutes). Made up, because the capture has no fixtures and no BPS: who played
  whom, and that every match is over with its bonus confirmed. So the replay
  proves substitutions and totals, not provisional bonus or the hours during
  matches; those have made-up cases in `live-team.test.mjs`.
- **The frontend in Node.** `helpers/app.mjs` loads the real `static/app.js`
  and `templates/index.html` into `helpers/mini-dom.mjs`. It reads the element
  fields out of `init()` with a regex, so keep the
  `this.x = document.getElementById("y")` style or update the helper
  (`app-loader.test.mjs` guards it). Compare objects made by `app.js` through
  `plain()`. The fake DOM has no layout, CSS, real focus or scrolling, and
  throws on selectors it does not know.
- **Chrome.** `helpers/browser.mjs` is the driver (DevTools Protocol, Node
  built-ins only, no knowledge of the app); `helpers/browser-app.mjs` starts
  the app and opens pages with a fixed `Date`, timezone Europe/Belgrade and
  en-GB. Unexpected requests and errors in the page fail the test. Under mobile
  emulation compare `scrollWidth` with the configured width, `innerWidth` grows
  with content. On macOS a run wakes Google's updater, which is not ours.
- `TEST_LOGS=1 npm test` shows the server's own log lines.

## Coverage as of Dec 29, 2026

| Part | Line coverage | How measured |
| --- | --- | --- |
| `server/` | 99.8% (every file 99.5% or more) | `NODE_V8_COVERAGE=<dir>`, a line counts when any copy of the file ran it |
| `static/app.js` in Node | 99.7%, branches 94% | `node --import ./tests/helpers/env.mjs --import ./tests/helpers/network.mjs --test --experimental-test-coverage --test-coverage-include='static/app.js' tests/app-*.test.mjs` |
| `static/app.js` in Chrome | 95.9% | Chrome's own data, `BROWSER_COVERAGE=<dir>`, merged the same way |
| `static/sw.js`, push edge function | covered by behaviour, not measured | |

- `npm run coverage` shows about 44% for the server. That is wrong: it counts
  one copy of files the tests load several times (`fpl-link.js`, `index.js`).
  Do not put a threshold on it.
- Executed code is not a checked screen. The browser suite is what checks
  screens.

## Not covered, and cannot reasonably be

- The real Premier League login and real FPL writes: the fakes prove our side
  only and will not notice FPL changing its API.
- Push delivery, the permission prompt, PWA install, pull to refresh and the
  in-app browser copy and paste: they need a phone.
- Vercel (routing, instances, its proxy) and the pg_cron jobs.
- The SQL in `supabase/migrations`: needs a running Postgres.
- CSS beyond overflow at 320, 412 and 1280 px and a few specific layouts.

## Known risks, accepted

- **The Cash table can be wrong for a few minutes after FPL finalizes a
  gameweek.** FPL changes two things, the finished flag and every manager's
  points, and nobody knows in which order. If the flag comes first, the month
  (and the half-season or season pot) shows as settled from points that are
  not final. It stays wrong until FPL updates the points, and then for up to 7
  minutes more (measured worst case 418 seconds): a manager's points are kept
  for 5 minutes and the table made from them for 2. The same limit holds when
  one manager's points were loaded later than the others'. Nothing settles
  before the flag, in any order (`cash-finalisation.test.mjs`).
- Two server instances have caches of their own, so two phones can show
  different cash for the same few minutes. An open page keeps the table it has:
  Cash refreshes only when a league loads.
- So **do not pay a month or a pot from the table right after a gameweek is
  finalized**. Wait, reopen the app, and compare the points with FPL's own.
- A hanging FPL is a timeout. A request gets 8 seconds and is not repeated,
  then the last good answer or an error is shown. A page that needs several
  answers one after the other can wait longer.
- Scout team: when FPL no longer lists two players of a saved squad, the guess
  of their positions is wrong in about 3% of combinations. That can change the
  Scout team's score, no money.
- Predictions still skip a manager, and In form a gameweek, that failed to
  load, without saying so.
- `_mergeFresherLiveStats` still matches players by name and club, not by code.
  Namesakes at one club stay on the Draft feed.

## What to check after a deploy

- Function logs: no line with `ERR_ERL_` (the rate limiter complaining about
  the proxy), and no storm of "Current gameweek from the last good answer" (a
  few while FPL is down are normal).
- `ratelimit-remaining` on `/api/config` counts down separately from two
  networks, for example wifi and mobile data. `trust proxy` is 1 on Vercel only.
- Installed apps reload exactly once on the first open after a deploy that
  changes `CACHE_NAME`.
- The Cash table around the next deadline (nothing may settle) and the next
  finalization (compare with FPL).
- The edge function `fpl-live-poll` is not part of the Vercel deploy. Deploy it
  by hand after `supabase login` as mladjosq@gmail.com; until then the "Goal
  conceded" fix is not live.

## The reviews of Dec 28 and 29, 2026

Two independent reviews went through the suites and the code. After them the
gameweek and its finished flag always come from one answer, a partial load is
an error instead of a cached result, double and blank gameweeks are scored
right, a slow answer cannot land in another league, the caches behind Cash are
short, requests to FPL have a timeout, and every deliberate break the reviewers
found uncaught has a test.

**Monthly points are all or nothing.** When one manager's points fail to load,
`getMonthlyPoints` throws: ranking the others without him would show a wrong
winner. Nothing partial is returned or cached. The frontend keeps the standings
on screen, shows no cash, and explains why under the table and on the Monthly
tab.
