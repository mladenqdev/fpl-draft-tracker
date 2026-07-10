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
