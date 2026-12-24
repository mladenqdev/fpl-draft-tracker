# Season Start Runbook — 2026/27

What to do, in order, once the Draft game comes back online. GW1 deadline:
**Fri Aug 21, 2026, 17:30 UTC**. August has two gameweeks (GW1 Aug 21,
GW2 Aug 28), so the first monthly cash settles after GW2.

The companion doc for the OTHER end of the season (snapshotting before the
July wipe) is the checklist in `FEATURES.md`.

**Status: steps 1–4 are DONE for 2026/27** (see the ✅ notes). Steps 5–8 are
the remaining live checks. Keep the step text for next August.

## 1. When draft.premierleague.com wakes up ✅

The API returns a "Game Updating" HTML page on every endpoint during the
yearly reset. Check with:

```bash
curl -s https://draft.premierleague.com/api/game | head -c 100
```

JSON = it's back. (The app degrades gracefully either way — the `_get()`
guard throws "FPL is updating" instead of rendering garbage.)

✅ Back online since **Aug 3, 2026**.

## 2. Create the league, capture the ids ✅

- Create the 2026/27 draft league on draft.premierleague.com and note the
  **new league id** (the old 20295 is gone forever).
- After all three join, grab the new **entry ids** from
  `https://draft.premierleague.com/api/league/<id>/details`
  (`league_entries[].entry_id`) and update the "Season status" section of
  `.claude/CLAUDE.md` so future sessions know them.

✅ League **390** ("fpl ps"), scoring **classic**, drafted Aug 15.
Entry ids: Mladen **781**, Uroš **195976**, Aleksandar **196788**.

## 3. Point the app at the new league ✅

Pick one:

- **Vercel env var (preferred, no code change):** set `LEAGUE_ID=<new id>`
  in the Vercel project settings and redeploy.
- Or edit the default in `server/config.js` and deploy.

Remember: the server-configured league always wins on page load — typing an
id in the UI is temporary by design.

✅ Done via `server/config.js` (there is no `LEAGUE_ID` env var on Vercel —
if one is ever added it silently wins, so check there first when the app
shows the wrong league).

## 4. Assets for the new clubs ✅

Promoted for 2026/27: **COV (Coventry), HUL (Hull), IPS (Ipswich)**.
Relegated: BUR, WHU, WOL (their files/colors can stay; they're harmless and
Legacy uses none of them).

- **Jerseys + badges: DONE (Aug 2026).** Downloaded from the official
  sources, keyed by the club's permanent `code` from the FPL bootstrap
  (`teams[].code` — stable across seasons, unlike the numeric ids):
  - badge: `https://resources.premierleague.com/premierleague25/badges-alt/{code}.svg`
    (the current set; the older `premierleague/badges/t{code}.svg` also works
    but can serve outdated crests)
  - shirt: `https://fantasy.premierleague.com/dist/img/shirts/standard/shirt_{code}-110.webp`
    (GK variant: `shirt_{code}_1-110.webp`)
  - 2026/27 codes: COV=9, HUL=88, IPS=40
  Use the same recipe for future promotions. If FPL refreshes the shirt art
  once the new-season kits drop, re-download the three shirts then.
- **Colors:** `TEAM_COLORS` in `server/data-processor.js` already has COV,
  HUL and IPS. Sanity-check the shades against the real kits once seen.

## 5. After the draft (mid/late August)

- Open **Stats → Draft** — the board should show all 45 picks immediately.
  Steals/busts stay locked until GW19 by design (`HINDSIGHT_MIN_GW`).
- Confirm **Standings** shows three 0-point entries and Cash column shows
  "–"/0 everywhere (nothing may settle before a ball is kicked).

**Expected pre-season empty states (not bugs).** Until GW1 is processed the
upstream `total_points` still holds *last season's* figures, so these tabs
deliberately show a placeholder instead of the data:

| Tab | Shows |
|---|---|
| Standings → Season, The Race card | "The race starts once GW1 has been played" |
| Stats → Bench Pts | "No bench points until GW1 has been played" |
| Stats → Draft | board visible, no points, "Draft complete" card |

All three unlock automatically on `current_gw > 0` — if they are still
empty after GW1 is final, that is a real bug.

## 6. Smoke test on deploy (10 minutes)

```bash
PORT=5099 LEAGUE_ID=<new id> node server/index.js
curl -s localhost:5099/api/league/<id>/standings   # 3 entries, totals 0
curl -s localhost:5099/api/league/<id>/draft       # 15 rounds after draft day
curl -s localhost:5099/api/gameweek/current        # 0 before GW1 deadline
node scripts/verify-autosubs.mjs                   # still ALL MATCH (2025/26 fixture)
```

Then on a phone (PWA): reinstall/refresh the app — the new icon and name
should appear; check Live tab shows "Lineup not available yet" gracefully
before GW1 lineups exist.

## 7. During GW1 (Aug 21–23) — eyes-on checks

- **Live tab**: polling starts at kickoff (not before), jerseys show the
  right clubs, autosub projection appears only for blanked starters after
  their matches finish.
- **Games tab**: fixtures + deadlines render, live scores tick.
- **Cash**: still all "–" (August completes after GW2 on Aug 28).

## 8. Known follow-ups (non-blocking, whenever)

- In-form/fixtures windows are hardcoded client-side (`gws=5`/`gws=3`)
  although the server accepts 1–10 — small UI toggle candidate.
- `static/app.js` (~3.7k lines) is due for an ES-module split
  (`live.js`, `race.js`, `transfers.js`, …) — browsers support modules
  without a build step. Good winter project, not a pre-season one.
- May–July 2027: run the season snapshot per `FEATURES.md` **before** the
  API wipe, and add the season to `LEGACY_SEASONS`.
