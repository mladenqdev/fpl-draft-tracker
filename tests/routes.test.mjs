// The Express app as Vercel runs it: with VERCEL=1 importing it starts no
// server, and the Scout team is saved to Supabase (faked here).
import { LEAGUE_ID, importServer } from './helpers/env.mjs';
import { installClock } from './helpers/clock.mjs';
import { listen, serveUpstream } from './helpers/network.mjs';
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

process.env.VERCEL = '1';
process.env.SUPABASE_URL = 'https://supabase.test';
process.env.SUPABASE_SERVICE_ROLE_KEY = 'service-role';
const { cache } = await importServer('cache.js');

const DEADLINE = '2026-12-26T11:00:00Z';
const DRAFT = 'https://draft.premierleague.com/api';
const FPL = 'https://fantasy.premierleague.com/api';

const PLAYERS = [1, 1, 1, 2, 2, 2, 2, 2, 3, 3, 3, 3, 3, 4, 4, 4].map((element_type, i) => ({
  id: i + 1, code: 5001 + i, web_name: `P${i + 1}`, element_type, team: 1, total_points: 0, status: 'a'
}));

let instance = 0;

// A new copy of the app each time: rate limits and the Scout team's last save
// are kept in memory
async function startApp(t) {
  cache.flush();
  const clock = installClock(t, '2026-12-25T12:00:00Z');
  const { default: app } = await importServer('index.js', { instance: ++instance });
  const saved = [];
  const down = new Set();
  const answers = {
    [`${DRAFT}/game`]: { current_event: 16, current_event_finished: true, next_event: 17 },
    [`${DRAFT}/bootstrap-static`]: {
      elements: PLAYERS,
      teams: [{ id: 1, name: 'Arsenal', short_name: 'ARS' }],
      events: { data: [{ id: 17, deadline_time: DEADLINE }] }
    },
    [`${DRAFT}/league/${LEAGUE_ID}/details`]: { league_entries: [{ entry_id: 2001, entry_name: 'Team 1' }] },
    [`${DRAFT}/league/${LEAGUE_ID}/element-status`]: {
      element_status: PLAYERS.map(({ id }) => ({ element: id, owner: null, status: 'a' }))
    },
    [`${DRAFT}/element-summary/1`]: { history: [], fixtures: [] },
    [`${DRAFT}/element-summary/4`]: { history: [], fixtures: [] },
    [`${FPL}/bootstrap-static/`]: { elements: PLAYERS.map(({ code }) => ({ code, ep_next: '3.5' })) },
    [`${FPL}/fixtures/`]: []
  };
  serveUpstream(t, ({ method, url, body }) => {
    if (down.has(url)) return { status: 503, data: 'maintenance' };
    if (url.startsWith('https://supabase.test/rest/v1/scout_teams')) {
      if (method === 'POST') saved.push(body);
      return { status: 200, data: [] };
    }
    return answers[url] && { status: 200, data: answers[url] };
  });
  return { ...(await listen(t, app)), clock, saved, down };
}

describe('player cards', () => {
  test('by Draft element id and by player code', async (t) => {
    const api = await startApp(t);
    const byId = await api.get('/api/player/4/card');
    assert.equal(byId.status, 200);
    assert.equal(byId.body.web_name, 'P4');
    assert.equal(byId.body.ep_next, 3.5);
    assert.deepEqual(await api.get('/api/player/by-code/5004/card'), byId);
  });

  test('404 for a player FPL does not know', async (t) => {
    const api = await startApp(t);
    assert.equal((await api.get('/api/player/999/card')).status, 404);
    assert.equal((await api.get('/api/player/by-code/999/card')).status, 404);
  });

  test('400 for something that is not a number', async (t) => {
    const api = await startApp(t);
    assert.equal((await api.get('/api/player/abc/card')).status, 400);
    assert.equal((await api.get('/api/player/by-code/abc/card')).status, 400);
  });

  test('400 for zero and negative ids', async (t) => {
    const api = await startApp(t);
    assert.equal((await api.get('/api/player/0/card')).status, 400);
    assert.equal((await api.get('/api/player/-5/card')).status, 400);
  });

  test('400 for zero and negative codes', async (t) => {
    const api = await startApp(t);
    assert.equal((await api.get('/api/player/by-code/0/card')).status, 400);
    assert.equal((await api.get('/api/player/by-code/-5/card')).status, 400);
  });

  test('400 for a number followed by other characters, or too long to be an id', async (t) => {
    const api = await startApp(t);
    for (const path of ['/api/player/4abc/card', '/api/player/by-code/5004abc/card', '/api/player/99999999999/card', '/api/player/by-code/99999999999/card']) {
      assert.equal((await api.get(path)).status, 400, path);
    }
  });

  test('500 when the match log cannot be loaded', async (t) => {
    const api = await startApp(t);
    api.down.add(`${DRAFT}/element-summary/4`);
    assert.equal((await api.get('/api/player/4/card')).status, 500);
  });
});

describe('Scout team', () => {
  test('the home league gets the view and the squad is saved', async (t) => {
    const api = await startApp(t);
    const { status, body } = await api.get(`/api/league/${LEAGUE_ID}/scout-team`);
    assert.equal(status, 200);
    assert.equal(body.next.event, 17);
    assert.equal(body.next.xi.length, 11);
    assert.equal(body.stored, true);
    assert.equal(api.saved.length, 1);
    assert.equal(api.saved[0].league_id, LEAGUE_ID);
    assert.equal(api.saved[0].event, 17);
    assert.equal(api.saved[0].squad.length, 15);
  });

  test('400 for any other league', async (t) => {
    const api = await startApp(t);
    for (const id of [LEAGUE_ID + 1, 'abc']) {
      assert.equal((await api.get(`/api/league/${id}/scout-team`)).status, 400, String(id));
    }
    assert.equal(api.saved.length, 0);
  });

  test('the snapshot for the scheduler saves before the deadline and not after', async (t) => {
    const api = await startApp(t);
    assert.deepEqual(await api.get('/api/scout-team/snapshot'), { status: 200, body: { event: 17, saved: true } });
    assert.equal(api.saved.length, 1);
    api.clock.set(DEADLINE);
    assert.deepEqual(await api.get('/api/scout-team/snapshot'), { status: 200, body: { event: 17, saved: false } });
    assert.equal(api.saved.length, 1);
  });

  test('500 when FPL cannot be reached', async (t) => {
    const api = await startApp(t);
    api.down.add(`${DRAFT}/league/${LEAGUE_ID}/element-status`);
    assert.equal((await api.get(`/api/league/${LEAGUE_ID}/scout-team`)).status, 500);
    assert.equal((await api.get('/api/scout-team/snapshot')).status, 500);
  });
});

test('gameweeks outside 1 to 38 are refused on the games route', async (t) => {
  const api = await startApp(t);
  assert.equal((await api.get('/api/games/0')).status, 400);
  assert.equal((await api.get('/api/games/39')).status, 400);
});

test('Connect FPL is off on a deployment without its secret', async (t) => {
  const api = await startApp(t);
  assert.equal((await api.get('/api/config')).body.fpl_link.enabled, false);
  const res = await api.post('/api/fpl/team', { key: 'x'.repeat(43) });
  assert.equal(res.status, 503);
  assert.equal(res.body.code, 'not_configured');
});
