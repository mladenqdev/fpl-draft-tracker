/**
 * The whole Express app over HTTP, in front of a small made-up league that
 * both FPL APIs know. Gameweek 2 is the current one. VERCEL and the Supabase
 * variables must be set (or left out) before this is imported.
 */
import { LEAGUE_ID, importServer } from './env.mjs';
import { installClock } from './clock.mjs';
import { listen } from './network.mjs';
import { DRAFT, FPL, serveFpl } from './server-upstream.mjs';

const { cache } = await importServer('cache.js');

export { DRAFT, FPL, LEAGUE_ID };
export const NOW = '2026-08-29T12:00:00Z';
export const ENTRY = 101;

const SLOTS = Array.from({ length: 15 }, (_, i) => i + 1);
const TYPES = [1, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 1, 2, 2, 3];
const EVENTS = [
  { id: 1, deadline_time: '2026-08-21T17:30:00Z', waivers_time: '2026-08-20T17:30:00Z' },
  { id: 2, deadline_time: '2026-08-28T17:30:00Z', waivers_time: '2026-08-27T17:30:00Z', is_current: true },
  { id: 3, deadline_time: '2026-09-04T17:30:00Z', waivers_time: '2026-09-03T17:30:00Z', is_next: true }
];
const TEAMS = [{ id: 1, name: 'Arsenal', short_name: 'ARS' }, { id: 2, name: 'Chelsea', short_name: 'CHE' }];
// The main game numbers the same players from 1001
const playersFrom = (offset) =>
  SLOTS.map((n) => ({
    id: offset + n, code: 5000 + n, web_name: `P${n}`, first_name: 'F', second_name: `L${n}`,
    element_type: TYPES[n - 1], team: 1, total_points: n, minutes: 90, status: 'a', news: '', ep_next: '2.0', form: '1.0'
  }));
// Player n scores n points a gameweek: 66 for the starters, 54 for the bench
const live = () => ({
  elements: Object.fromEntries(SLOTS.map((n) => [n, { stats: { minutes: 90, total_points: n, bonus: 1, bps: n } }])), fixtures: []
});

export function leagueAnswers() {
  const lineup = { picks: SLOTS.map((n) => ({ element: n, position: n, multiplier: 1 })), subs: [] };
  return {
    [`${DRAFT}/game`]: { current_event: 2, current_event_finished: true, next_event: 3 },
    [`${DRAFT}/bootstrap-static`]: { elements: playersFrom(0), teams: TEAMS, events: { data: EVENTS } },
    [`${DRAFT}/league/${LEAGUE_ID}/details`]: {
      league: { id: LEAGUE_ID, name: 'Test League' },
      league_entries: [{ id: 11, entry_id: ENTRY, entry_name: 'Alpha', player_first_name: 'Ana', player_last_name: 'One' }],
      standings: [{ league_entry: 11, rank: 1, last_rank: 1, event_total: 66, total: 132 }]
    },
    [`${DRAFT}/league/${LEAGUE_ID}/element-status`]: { element_status: [{ element: 1, owner: ENTRY }, { element: 2, owner: null }] },
    [`${DRAFT}/draft/league/${LEAGUE_ID}/transactions`]: {
      transactions: [{
        id: 1, entry: ENTRY, event: 2, element_in: 5, element_out: 4, kind: 'w', result: 'a', added: '2026-08-27T17:30:00Z'
      }]
    },
    [`${DRAFT}/draft/${LEAGUE_ID}/choices`]: { choices: [{ index: 1, round: 1, entry: ENTRY, element: 3 }] },
    [`${DRAFT}/entry/${ENTRY}/history`]: { history: [{ event: 1, points: 60 }, { event: 2, points: 66 }] },
    [`${DRAFT}/entry/${ENTRY}/event/1`]: lineup,
    [`${DRAFT}/entry/${ENTRY}/event/2`]: lineup,
    [`${DRAFT}/event/1/live`]: live(),
    [`${DRAFT}/event/2/live`]: live(),
    [`${DRAFT}/element-summary/3`]: { history: [], fixtures: [] },
    [`${FPL}/event/2/live/`]: { elements: [] },
    [`${FPL}/fixtures/`]: [
      {
        id: 7, event: 2, team_h: 1, team_a: 2, team_h_score: 1, team_a_score: 0, started: true, finished: true,
        finished_provisional: true, kickoff_time: '2026-08-29T11:30:00Z', stats: []
      },
      { id: 8, event: 3, team_h: 2, team_a: 1, team_h_difficulty: 4, team_a_difficulty: 2, kickoff_time: '2026-09-05T14:00:00Z' }
    ],
    [`${FPL}/bootstrap-static/`]: { elements: playersFrom(1000), teams: TEAMS, events: EVENTS }
  };
}

/** Like listen() from network.mjs, for requests with other methods and headers. */
export async function serveApp(t, app) {
  let server;
  await listen(t, {
    listen: (...args) => {
      server = app.listen(...args);
      return server;
    }
  });
  const base = `http://127.0.0.1:${server.address().port}`;

  return async function request(path, { method = 'GET', headers = {}, json, body } = {}) {
    const res = await fetch(base + path, {
      method,
      headers: { ...(json !== undefined || body !== undefined ? { 'content-type': 'application/json' } : {}), ...headers },
      body: body ?? (json === undefined ? undefined : JSON.stringify(json))
    });
    const text = await res.text();
    let data = null;
    try {
      data = JSON.parse(text);
    } catch {
      // Not JSON (the page, the service worker)
    }
    return { status: res.status, headers: res.headers, text, body: data };
  };
}

/** A copy of the app (its rate limits are per copy) with an empty cache. */
export async function startApp(t, { instance, also, answers = {} } = {}) {
  cache.flush();
  // Left behind by a test that failed while FPL was not answering
  cache.pending.clear();
  const clock = installClock(t, NOW);
  const { default: app } = await importServer('index.js', { instance });
  const upstream = serveFpl(t, { ...leagueAnswers(), ...answers }, { also });
  const request = await serveApp(t, app);
  return { request, get: (path) => request(path), upstream, clock, cache };
}
