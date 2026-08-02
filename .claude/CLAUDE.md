# Project: FPL Draft Tracker

Private FPL Draft league tracker for a 3-manager league. Express (ESM) API
proxy + vanilla JS PWA frontend, deployed on Vercel serverless. No build
step, no framework, **no new npm dependencies**. Primary client is the
installed PWA on phones. Detailed feature docs + season procedures live in
`FEATURES.md`.

## Commands

- `npm start` / `npm run dev` — local server on :5050 (use `PORT=5099` for testing so the dev instance stays free)
- `node --check <file>` — only syntax gate; repo has no tests/linter
- `node scripts/verify-autosubs.mjs` — autosub projection acceptance sweep (must print ALL MATCH)
- `node scripts/snapshot-season.mjs <leagueId> <slug>` — capture a finished season for the Legacy tab (**must run May–early July**, the Draft API wipes the season every July — see FEATURES.md checklist)

## Architecture map

- `server/index.js` — Express routes + rate limiters (global 100/15min; live route exempt, own 600/15min; `/api/debug/*` local-dev only)
- `server/api-client.js` — upstream wrappers, all cached via `cache.wrap`
- `server/data-processor.js` — feature computation (standings, monthly, bench, predictions, draft recap, season story, transactions, live team + autosub projection)
- `server/cache.js` — in-memory node-cache singleton + `CACHE_TTL` map
- `static/app.js` — single `FPLDraftApp` class, template-literal `innerHTML` rendering, hash navigation (`#tab/subtab`)
- `templates/index.html`, `static/styles.css` (mobile breakpoint `@media (max-width: 768px)`)
- Upstream APIs: `draft.premierleague.com/api` (draft element ids) and `fantasy.premierleague.com/api` (FPL element ids) — **different id spaces**; bridge by `web_name|team` only where unavoidable

## Season status (as of Aug 2026 — season 2026/27 starts Aug 21)

- Draft API is still in its yearly reset: **every** draft.premierleague.com endpoint returns an HTML "Game Updating" page **with HTTP 200** — axios hands back a string, nothing throws, and the UI degrades to "Unknown League" / GW 1. The poisoned value can also get cached (up to 24h for `game:current`). There is no guard for this yet.
- League 20295 (2025/26) is wiped from the API forever; the only surviving copies are `static/legacy/2025-26.json` and `scripts/fixtures/sweep-2025-26.json`. 2025/26 entry ids (historical): Mladen 90311, Uroš 94163, Aleksandar 109588 — new ones arrive with the new league.
- 2026/27 clubs (confirmed from classic FPL bootstrap): promoted **COV, HUL, IPS**; relegated BUR, WHU, WOL. All numeric team ids reshuffled again (CHE=6, TOT=19, SUN=20…).
- At go-live: update `config.js LEAGUE_ID` (server config ALWAYS wins over the UI input — `checkConfig()` overrides localStorage), add COV+HUL to `TEAM_COLORS`, and fix/refresh `static/jerseys/` (see gotcha below). Full checklist in FEATURES.md.

## Critical gotchas

- node-cache runs with `useClones: false` — cached arrays/objects are shared references; **copy before sorting/mutating** (`[...arr].sort()`)
- Sub-tab hash allowlists are **duplicated** in app.js (`validStandingsSubTabs` ×2, `validStatsSubTabs` ×2) — a new sub-tab must be added to BOTH copies, plus a branch in `loadStatsSubTabData()` and a `*Loaded` flag reset in `loadLeague()`
- FPL **Draft ≠ classic FPL**: no captains (`multiplier` is 1 for all 15 picks); after a GW is finalized `entry/{id}/event/{gw}` picks are already post-autosub and `subs` lists the swaps
- The league gets a **new id every August** (`config.js LEAGUE_ID`); before the first deadline `game.current_event` is `null` and `getCurrentGameweek()` falls back to 1 — beware "GW1 already played" logic (cash, monthly)
- Team colors keyed by `short_name` (`TEAM_COLORS` in data-processor) — add newly promoted clubs each season. **Jerseys are NOT**: `getJerseyPath()` uses numeric team id against `static/jerseys/{id}.webp` (+ a hardcoded `teamId === 11` PNG hack), so every id reshuffle breaks the crests until re-keyed by short_name
- Cash rules live at the top of `static/app.js` (`CASH_BY_RANK` monthly 3500/−1500/−2000, `BIG_CASH_BY_RANK` 20000/−8000/−12000 at `MID_SEASON_GW=19` and season end) — computed client-side in `computeSeasonCash()` purely from `monthlyData`; no server endpoint
- Draft choices API: `index` = overall pick (1..45), `pick` = within-round
- `seconds_to_pick` is null for every pick; `entry_history` in entry/event can be `{}`

## Docs

- `FEATURES.md` — feature changelog + the **end-of-season snapshot checklist** (time-critical every May–July). Cash feature is not yet documented there.
- `CACHING.md` — **stale**: describes a pre-2026 cache layout, mentions none of the current 17 `CACHE_TTL` keys. Don't trust it; `server/cache.js` is the source of truth.

## Workflow rules

- **Mobile/PWA first**: verify every UI change at 412×915 with puppeteer-core mobile emulation (`isMobile: true, hasTouch: true`, Chrome via `executablePath`) — plain headless `--window-size` reports false horizontal overflow
- **Git**: always ASK before committing; messages short lowercase in the style of existing history; NO Co-Authored-By/AI trailers; never push
- Verification recipe: `node --check` → `PORT=5099 node server/index.js` → curl the endpoint → mobile screenshot of the affected tab
