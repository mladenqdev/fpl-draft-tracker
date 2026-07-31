# context-mode — MANDATORY routing rules

context-mode MCP tools available. Rules protect context window from flooding. One unrouted command dumps 56 KB into context.

## Think in Code — MANDATORY

Analyze/count/filter/compare/search/parse/transform data: **write code** via `ctx_execute(language, code)`, `console.log()` only the answer. Do NOT read raw data into context. PROGRAM the analysis, not COMPUTE it. Pure JavaScript — Node.js built-ins only (`fs`, `path`, `child_process`). `try/catch`, handle `null`/`undefined`. One script replaces ten tool calls.

## BLOCKED — do NOT attempt

### curl / wget — BLOCKED

Intercepted and replaced with error. Do NOT retry.
Use: `ctx_fetch_and_index(url, source)` or `ctx_execute(language: "javascript", code: "const r = await fetch(...)")`

### Inline HTTP — BLOCKED

`fetch('http`, `requests.get(`, `requests.post(`, `http.get(`, `http.request(` — intercepted. Do NOT retry.
Use: `ctx_execute(language, code)` — only stdout enters context

### WebFetch — BLOCKED

Use: `ctx_fetch_and_index(url, source)` then `ctx_search(queries)`

## REDIRECTED — use sandbox

### Bash (>20 lines output)

Bash ONLY for: `git`, `mkdir`, `rm`, `mv`, `cd`, `ls`, `npm install`, `pip install`.
Otherwise: `ctx_batch_execute(commands, queries)` or `ctx_execute(language: "javascript", code: "...")`. Use `language: "shell"` only when code matches the host shell.

### Read (for analysis)

Reading to **Edit** → Read correct. Reading to **analyze/explore/summarize** → `ctx_execute_file(path, language, code)`.

### Grep — may flood context

Use `ctx_execute(language: "javascript", code: "...")` in sandbox for portable filtering/counting.

## Tool selection

0. **MEMORY**: `ctx_search(sort: "timeline")` — after resume, check prior context before asking user.
1. **GATHER**: `ctx_batch_execute(commands, queries)` — runs all commands, auto-indexes, returns search. ONE call replaces 30+. Each command: `{label: "header", command: "..."}`.
2. **FOLLOW-UP**: `ctx_search(queries: ["q1", "q2", ...])` — all questions as array, ONE call (default relevance mode).
3. **PROCESSING**: `ctx_execute(language, code)` | `ctx_execute_file(path, language, code)` — sandbox, only stdout enters context.
4. **WEB**: `ctx_fetch_and_index(url, source)` then `ctx_search(queries)` — raw HTML never enters context.
5. **INDEX**: `ctx_index(content, source)` — store in FTS5 for later search.

## Parallel I/O batches

For multi-URL fetches or multi-API calls, **always** include `concurrency: N` (1-8):

- `ctx_batch_execute(commands: [3+ network commands], concurrency: 5)` — gh, curl, dig, docker inspect, multi-region cloud queries
- `ctx_fetch_and_index(requests: [{url, source}, ...], concurrency: 5)` — multi-URL batch fetch

**Use concurrency 4-8** for I/O-bound work (network calls, API queries). **Keep concurrency 1** for CPU-bound (npm test, build, lint) or commands sharing state (ports, lock files, same-repo writes).

GitHub API rate-limit: cap at 4 for `gh` calls.

## Subagent routing

Routing block auto-injected into subagent prompts. Bash-type subagents upgraded to general-purpose. No manual instruction needed.

## Output

Write artifacts to FILES — never inline. Return: file path + 1-line description.
Descriptive source labels for `ctx_search(source: "label")`.

## Session Continuity

Skills, roles, and decisions persist for the entire session. Do not abandon them as the conversation grows.

## Memory

Session history is persistent and searchable. On resume, search BEFORE asking the user:

| Need                        | Command                                                                    |
| --------------------------- | -------------------------------------------------------------------------- |
| What were we working on?    | `ctx_search(queries: ["summary"], source: "compaction", sort: "timeline")` |
| What was the first request? | `ctx_search(queries: ["prompt"], source: "user-prompt", sort: "timeline")` |
| What did we decide?         | `ctx_search(queries: ["decision"], source: "decision", sort: "timeline")`  |
| What NOT to repeat?         | `ctx_search(queries: ["rejected"], source: "rejected-approach")`           |
| What constraints exist?     | `ctx_search(queries: ["constraint"], source: "constraint")`                |

DO NOT ask "what were we working on?" — SEARCH FIRST.
If search returns 0 results, proceed as a fresh session.

## ctx commands

| Command       | Action                                                                            |
| ------------- | --------------------------------------------------------------------------------- |
| `ctx stats`   | Call `ctx_stats` MCP tool, display full output verbatim                           |
| `ctx doctor`  | Call `ctx_doctor` MCP tool, run returned shell command, display as checklist      |
| `ctx upgrade` | Call `ctx_upgrade` MCP tool, run returned shell command, display as checklist     |
| `ctx purge`   | Call `ctx_purge` MCP tool with confirm: true. Warns before wiping knowledge base. |

After /clear or /compact: knowledge base and session stats preserved. Use `ctx purge` to start fresh.

# Picking the right models for workflows and subagents

Fable 5 is the ORCHESTRATOR; Opus and Sonnet are the EXECUTORS. Rankings, higher = better. Cost reflects tokens actually burned (higher = cheaper to run). Intelligence is how hard a problem you can hand the model unsupervised. Taste covers UI/UX, code quality, API design, and copy.

| model    | cost | intelligence | taste |
| -------- | ---- | ------------ | ----- |
| sonnet-5 | 5    | 5            | 7     |
| opus-4.8 | 4    | 7            | 8     |
| fable-5  | 2    | 9            | 9     |

How to apply:

- **Fable 5 orchestrates, it does not grind.** The main loop (Fable) owns: decomposition, plan design, judging subagent output, cross-service synthesis, final review, and anything wire/money-critical (bincode layouts, wallet sagas, settlement math). Do NOT spawn Fable subagents for work an executor can do — Fable's tokens are the most expensive in the fleet; spend them on decisions, not diffs.
- **Route by task difficulty, decided per task at spawn time:**
  - `model: 'sonnet'` — routine and mechanical: clear-spec implementation from an approved plan, broad Explore/search sweeps, characterization tests that copy an existing scaffold, data extraction, doc digests, rename/move refactors.
  - `model: 'opus'` — hard executor work: tricky logic with unclear edge cases, anything user-facing (UI, copy, API design — needs taste ≥ 7 per the table), adversarial verification of findings, Plan agents, debugging with a non-obvious root cause.
  - omit `model` (inherit Fable) — ONLY for judge/synthesis stages inside workflows where the verdict feeds a decision Fable would otherwise re-derive itself.
- **These are defaults, not limits — standing permission to escalate.** If Sonnet's output doesn't meet the bar, rerun or redo the work with Opus without asking; if Opus fails, Fable does it in the main loop. Judge the output, not the price tag. Escalating costs less than shipping mediocre work.
- **Cost is a tie-breaker only.** When axes conflict for anything that ships: intelligence > taste > cost.
- **Never use Haiku.**
- Mechanics: pass the model via the Agent tool's `model` parameter or the Workflow `agent()` call's `opts.model`; pair with `effort: 'low'` for cheap mechanical stages and higher tiers only for the hardest verify/judge stages.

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

## Critical gotchas

- node-cache runs with `useClones: false` — cached arrays/objects are shared references; **copy before sorting/mutating** (`[...arr].sort()`)
- Sub-tab hash allowlists are **duplicated** in app.js (`validStandingsSubTabs` ×2, `validStatsSubTabs` ×2) — a new sub-tab must be added to BOTH copies, plus a branch in `loadStatsSubTabData()` and a `*Loaded` flag reset in `loadLeague()`
- FPL **Draft ≠ classic FPL**: no captains (`multiplier` is 1 for all 15 picks); after a GW is finalized `entry/{id}/event/{gw}` picks are already post-autosub and `subs` lists the swaps
- The league gets a **new id every August** (`config.js LEAGUE_ID`, currently 20295 = 2025/26); entry ids 2025/26: Mladen 90311, Uroš 94163, Aleksandar 109588
- Team colors keyed by `short_name` (`TEAM_COLORS` in data-processor) — add newly promoted clubs each season
- Draft choices API: `index` = overall pick (1..45), `pick` = within-round

## Workflow rules

- **Mobile/PWA first**: verify every UI change at 412×915 with puppeteer-core mobile emulation (`isMobile: true, hasTouch: true`, Chrome via `executablePath`) — plain headless `--window-size` reports false horizontal overflow
- **Git**: always ASK before committing; messages short lowercase in the style of existing history; NO Co-Authored-By/AI trailers; never push
- Verification recipe: `node --check` → `PORT=5099 node server/index.js` → curl the endpoint → mobile screenshot of the affected tab
