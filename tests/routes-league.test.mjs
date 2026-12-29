// Every read-only route over HTTP, loaded as on Vercel so nothing binds a port
// by itself. The rate limits apply per copy of the app, hence a new copy for
// each test. No Supabase is configured here.
import './helpers/env.mjs';
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

process.env.VERCEL = '1';
const { DRAFT, FPL, ENTRY, LEAGUE_ID, leagueAnswers, startApp } = await import('./helpers/server-app.mjs');
const { inTime } = await import('./helpers/server-upstream.mjs');

let copies = 0;
const start = (t, options) => startApp(t, { instance: `routes${++copies}`, ...options });

const LEAGUE = `/api/league/${LEAGUE_ID}`;
const DETAILS = `${DRAFT}/league/${LEAGUE_ID}/details`;
const FIXTURES = `${FPL}/fixtures/`;

// path, what a good answer looks like, the upstream address it cannot do without
const ROUTES = [
  [`${LEAGUE}/info`, (b) => assert.deepEqual(b, { name: 'Test League', id: LEAGUE_ID }), DETAILS],
  [`${LEAGUE}/standings`, (b) => assert.deepEqual([b[0].entry_name, b[0].total_points], ['Alpha', 132]), DETAILS],
  [`${LEAGUE}/monthly`, (b) => assert.deepEqual([b[0].month_key, b[0].winner.total_points, b[0].played_gws], ['2026-08', 126, 2]), `${DRAFT}/entry/${ENTRY}/history`],
  [`${LEAGUE}/story`, (b) => assert.deepEqual(b.series[0].cumulative, [60, 126]), DETAILS],
  [`${LEAGUE}/draft`, (b) => assert.equal(b.rounds[0].picks[0].name, 'P3'), `${DRAFT}/draft/${LEAGUE_ID}/choices`],
  [`${LEAGUE}/bench`, (b) => assert.equal(b.entries[0].total_bench_points, 108), DETAILS],
  [`${LEAGUE}/transactions`, (b) => assert.equal(b.feed[0].net_gain, 1), `${DRAFT}/draft/league/${LEAGUE_ID}/transactions`],
  [`${LEAGUE}/predictions`, (b) => assert.equal(b.entries[0].predicted_points, 22), DETAILS],
  [`${LEAGUE}/live/${ENTRY}`, (b) => assert.deepEqual([b.entry_name, b.total_points, b.bench_points], ['Alpha', 66, 54]), DETAILS],
  ['/api/player/by-code/5003/card', (b) => assert.equal(b.web_name, 'P3'), `${DRAFT}/element-summary/3`],
  ['/api/gameweek/current', (b) => assert.deepEqual(b, { current_gameweek: 2 }), `${DRAFT}/game`],
  ['/api/deadlines', (b) => assert.deepEqual([b.next_gw, b.next_deadline], [3, '2026-09-04T17:30:00Z']), `${DRAFT}/bootstrap-static`],
  ['/api/games', (b) => assert.deepEqual([b.selected_gw, b.schedule[0].fixtures[0].id], [2, 7]), FIXTURES],
  ['/api/games/3', (b) => assert.deepEqual([b.selected_gw, b.schedule[0].fixtures[0].id], [3, 8]), FIXTURES],
  ['/api/fixture/7/stats', (b) => assert.deepEqual([b.home_team, b.home_score], ['Arsenal', 1]), FIXTURES],
  ['/api/players/in-form', (b) => assert.deepEqual([b.players[0].name, b.players[0].total_points], ['P15', 30]), `${DRAFT}/bootstrap-static`],
  ['/api/fixtures/difficulty', (b) => assert.deepEqual([b.teams[0].team_short, b.teams[0].avg_difficulty], ['ARS', 2]), FIXTURES],
  ['/api/players/data', (b) => assert.deepEqual([b.players.length, b.next_gw, b.owned_player_ids], [15, 3, []]), `${FPL}/bootstrap-static/`]
];

describe('every route answers, and says so when FPL does not', () => {
  for (const [path, check, needs] of ROUTES) {
    test(path.replace(String(LEAGUE_ID), ':league'), async (t) => {
      const { get, upstream } = await start(t);
      upstream.down.add(needs);
      const failed = await get(path);
      assert.equal(failed.status, 500);
      assert.equal(typeof failed.body.error, 'string');

      upstream.down.clear();
      const ok = await get(path);
      assert.equal(ok.status, 200, 'the failure was not cached');
      check(ok.body);
    });
  }
});

describe('a partial load is an error and is not kept', () => {
  for (const [route, url] of [
    ['bench', `${DRAFT}/event/1/live`], ['transactions', `${DRAFT}/event/1/live`],
    ['story', `${DRAFT}/entry/${ENTRY}/history`], ['monthly', `${DRAFT}/entry/${ENTRY}/history`]
  ]) {
    test(route, async (t) => {
      const { get, upstream } = await start(t);
      upstream.down.add(url);
      const failed = await get(`${LEAGUE}/${route}`);
      assert.equal(failed.status, 500);
      assert.match(failed.body.error, /^Could not load .* Try again in a minute\.$/);
      upstream.down.clear();
      assert.equal((await get(`${LEAGUE}/${route}`)).status, 200);
    });
  }
});

describe('a bench without all its lineups', () => {
  const LINEUP = `${DRAFT}/entry/${ENTRY}/event/1`;

  test('is an error and is not kept', async (t) => {
    const { get, upstream } = await start(t);
    upstream.down.add(LINEUP);
    const failed = await get(`${LEAGUE}/bench`);
    assert.deepEqual([failed.status, failed.body.error], [500, 'Could not load the lineups of gameweek 1 from FPL. Try again in a minute.']);
    upstream.down.clear();
    assert.equal((await get(`${LEAGUE}/bench`)).body.entries[0].total_bench_points, 108);
  });

  test('is complete for a manager who had none that week', async (t) => {
    const { get, upstream } = await start(t);
    upstream.missing.add(LINEUP);
    const { status, body } = await get(`${LEAGUE}/bench`);
    assert.deepEqual([status, body.entries[0].total_bench_points, body.entries[0].gameweeks.length], [200, 54, 1]);
  });
});

describe('when FPL takes a request and never answers', () => {
  const GAME = `${DRAFT}/game`;

  test('/game: the last good state is used, and the new one after FPL is back', async (t) => {
    const { get, upstream, clock } = await start(t);
    assert.equal((await get(`${LEAGUE}/monthly`)).body[0].played_gws, 2);
    upstream.hanging.add(GAME);
    clock.advance({ minutes: 6 });

    const waiting = [get(`${LEAGUE}/monthly`), get('/api/gameweek/current'), get(`${LEAGUE}/live/${ENTRY}`)];
    await upstream.waitingFor(1);
    clock.advance({ seconds: 8 });
    upstream.giveUp();
    const [monthly, gameweek, live] = await inTime(Promise.all(waiting));
    assert.deepEqual([monthly.status, monthly.body[0].played_gws], [200, 2]);
    assert.deepEqual(gameweek.body, { current_gameweek: 2 });
    assert.equal(live.body.total_points, 66);

    // Nobody waits again right away
    const asked = upstream.count(GAME);
    assert.equal((await inTime(get('/api/gameweek/current'))).status, 200);
    assert.equal(upstream.count(GAME), asked);

    upstream.hanging.clear();
    upstream.answers[GAME] = { current_event: 3, current_event_finished: false };
    clock.advance({ seconds: 31 });
    assert.deepEqual((await inTime(get('/api/gameweek/current'))).body, { current_gameweek: 3 });
  });

  test('/game on a server that has just started: an error, then an answer', async (t) => {
    const { get, upstream, clock } = await start(t);
    upstream.hanging.add(GAME);
    const waiting = get('/api/gameweek/current');
    await upstream.waitingFor(1);
    clock.advance({ seconds: 8 });
    upstream.giveUp();
    const failed = await inTime(waiting);
    assert.deepEqual([failed.status, failed.body.error], [500, 'FPL did not answer in time. Try again in a minute.']);
    upstream.hanging.clear();
    assert.equal((await inTime(get('/api/gameweek/current'))).status, 200);
  });

  test("a manager's points: an error, then an answer", async (t) => {
    const url = `${DRAFT}/entry/${ENTRY}/history`;
    const { get, upstream, clock } = await start(t);
    await get(`${LEAGUE}/monthly`);
    upstream.hanging.add(url);
    clock.advance({ minutes: 6 });
    const waiting = get(`${LEAGUE}/monthly`);
    await upstream.waitingFor(1);
    clock.advance({ seconds: 8 });
    upstream.giveUp();
    const failed = await inTime(waiting);
    assert.equal(failed.status, 500);
    assert.match(failed.body.error, /every manager's points/);
    upstream.hanging.clear();
    assert.equal((await inTime(get(`${LEAGUE}/monthly`))).status, 200);
  });

  test('the live points: the last good ones', async (t) => {
    const url = `${DRAFT}/event/2/live`;
    const { get, upstream, clock } = await start(t);
    await get(`${LEAGUE}/live/${ENTRY}`);
    upstream.hanging.add(url);
    clock.advance({ minutes: 1 });
    const waiting = get(`${LEAGUE}/live/${ENTRY}`);
    await upstream.waitingFor(1);
    clock.advance({ seconds: 8 });
    upstream.giveUp();
    assert.equal((await inTime(waiting)).body.total_points, 66);
  });
});

describe('results of the heavy routes are kept', () => {
  for (const [name, minutes] of [['monthly', 2], ['story', 60], ['draft', 60], ['bench', 360], ['transactions', 360], ['predictions', 180]]) {
    test(`${name} for ${minutes} minutes, for this league only`, async (t) => {
      const { get, clock, cache } = await start(t, {
        answers: { [`${DRAFT}/league/5/details`]: {}, [`${DRAFT}/draft/5/choices`]: {}, [`${DRAFT}/draft/league/5/transactions`]: {} }
      });
      const key = `league:${LEAGUE_ID}:${name}`;
      const { body } = await get(`${LEAGUE}/${name}`);
      cache.set(key, { marked: true }, (minutes * 60));
      assert.deepEqual((await get(`${LEAGUE}/${name}`)).body, { marked: true });
      assert.notDeepEqual((await get(`/api/league/5/${name}`)).body, { marked: true });

      cache.flush();
      await get(`${LEAGUE}/${name}`);
      clock.advance({ minutes: minutes - 1 });
      assert.ok(cache.get(key), 'still kept');
      clock.advance({ minutes: 2 });
      assert.equal(cache.get(key), undefined);
      assert.deepEqual((await get(`${LEAGUE}/${name}`)).body, body);
    });
  }
});

describe('ids in the address', () => {
  const leagueRoutes = ['info', 'standings', 'monthly', 'story', 'draft', 'bench', 'transactions', 'predictions', `live/${ENTRY}`];

  test('a league id that is not a number is refused by every route', async (t) => {
    const { get, upstream } = await start(t);
    for (const route of leagueRoutes) {
      const res = await get(`/api/league/abc/${route}`);
      assert.deepEqual([res.status, res.body], [400, { error: 'Invalid league ID format' }], route);
    }
    assert.equal(upstream.requests.length, 0);
  });

  test('a league id is a whole number up to nine digits', async (t) => {
    const { get } = await start(t, { answers: { [`${DRAFT}/league/999999999/details`]: {} } });
    for (const id of ['3902d2d2', '0', '-5', '1.5', '1000000000', '%20', '1e3']) {
      assert.equal((await get(`/api/league/${id}/info`)).status, 400, id);
    }
    assert.equal((await get('/api/league/999999999/info')).status, 200);
  });

  test('a manager id must be a positive number', async (t) => {
    const { get } = await start(t);
    for (const id of ['abc', '0', '-3']) {
      const res = await get(`${LEAGUE}/live/${id}`);
      assert.deepEqual([res.status, res.body], [400, { error: 'Invalid entry ID' }], id);
    }
  });

  test('a match id must be a positive number, an unknown one is 404', async (t) => {
    const { get } = await start(t);
    for (const id of ['abc', '0', '-3']) assert.equal((await get(`/api/fixture/${id}/stats`)).status, 400, id);
    const unknown = await get('/api/fixture/999/stats');
    assert.deepEqual([unknown.status, unknown.body], [404, { error: 'Fixture not found' }]);
  });

  test('a gameweek is 1 to 38', async (t) => {
    const { get } = await start(t);
    for (const gw of ['0', '39', '-1', 'abc']) {
      const res = await get(`/api/games/${gw}`);
      assert.deepEqual([res.status, res.body], [400, { error: 'Gameweek must be between 1 and 38' }], gw);
    }
    for (const gw of ['1', '38']) assert.equal((await get(`/api/games/${gw}`)).status, 200, gw);
  });

  for (const [name, path] of [
    ['a manager id', `${LEAGUE}/live/101abc`], ['a match id', '/api/fixture/7abc/stats'], ['a gameweek', '/api/games/2abc']
  ]) {
    test(`letters after ${name} are refused`, async (t) => {
      const { get } = await start(t);
      assert.equal((await get(path)).status, 400);
    });
  }
});

describe('numbers in the query are kept within limits', () => {
  test('gameweeks for players in form: 1 to 10, else 5', async (t) => {
    const gameweeks = Array.from({ length: 14 }, (_, i) => i + 1);
    const { get } = await start(t, {
      answers: {
        [`${DRAFT}/game`]: { current_event: 14 },
        ...Object.fromEntries(gameweeks.map((gw) => [`${DRAFT}/event/${gw}/live`, { elements: {} }]))
      }
    });
    for (const [query, count] of [['', 5], ['?gws=', 5], ['?gws=abc', 5], ['?gws=0', 1], ['?gws=-4', 1], ['?gws=3', 3], ['?gws=99', 10]]) {
      const { body } = await get(`/api/players/in-form${query}`);
      assert.equal(body.gw_range.length, count, query);
    }
  });

  test('number of players in form: 1 to 50, else 10', async (t) => {
    const many = Object.fromEntries(Array.from({ length: 60 }, (_, i) => [i + 1, { stats: { total_points: 1 } }]));
    const { get } = await start(t, {
      answers: { [`${DRAFT}/event/1/live`]: { elements: many }, [`${DRAFT}/event/2/live`]: { elements: many } }
    });
    for (const [query, count] of [['', 10], ['?top=0', 1], ['?top=20', 20], ['?top=500', 50]]) {
      assert.equal((await get(`/api/players/in-form${query}`)).body.players.length, count, query);
    }
  });

  test('gameweeks of fixture difficulty: 1 to 10, else 3', async (t) => {
    const { get } = await start(t);
    for (const [query, count] of [['', 3], ['?gws=0', 1], ['?gws=5', 5], ['?gws=99', 10]]) {
      assert.equal((await get(`/api/fixtures/difficulty${query}`)).body.upcoming_gws.length, count, query);
    }
  });
});

describe('the player table', () => {
  const STATUS = `${DRAFT}/league/${LEAGUE_ID}/element-status`;
  const WITH_LEAGUE = `/api/players/data?league_id=${LEAGUE_ID}`;

  test('with a league it says who owns whom, in main game ids', async (t) => {
    const { get } = await start(t);
    const { body } = await get(WITH_LEAGUE);
    assert.deepEqual(body.owned_player_ids, [1001]);
    assert.deepEqual(body.owned_by, { 1001: { entry_id: ENTRY, entry_name: 'Alpha', manager: 'Ana One' } });
    assert.deepEqual((await get('/api/players/data')).body.owned_player_ids, [], 'kept apart from the table without a league');
  });

  test('a bad league id is refused', async (t) => {
    const { get } = await start(t);
    assert.equal((await get('/api/players/data?league_id=12x')).status, 400);
  });

  test('works without the Draft API, which has its reset every summer', async (t) => {
    const { get, upstream } = await start(t);
    for (const url of Object.keys(upstream.answers)) if (url.startsWith(DRAFT)) upstream.updating.add(url);
    const { status, body } = await get(WITH_LEAGUE);
    assert.equal(status, 200);
    assert.equal(body.players.length, 15);
    assert.deepEqual([body.current_gw, body.next_gw, body.owned_player_ids, body.owned_by], [0, 1, [], {}]);
  });

  test('owners are back as soon as the Draft API is', async (t) => {
    const { get, upstream } = await start(t);
    upstream.down.add(STATUS);
    await get(WITH_LEAGUE);
    upstream.down.clear();
    assert.deepEqual((await get(WITH_LEAGUE)).body.owned_player_ids, [1001]);
  });

  test('so is the gameweek', async (t) => {
    const { get, upstream } = await start(t);
    upstream.down.add(`${DRAFT}/game`);
    assert.equal((await get('/api/players/data')).body.current_gw, 0);
    upstream.down.clear();
    assert.equal((await get('/api/players/data')).body.current_gw, 2);
  });

  test('a complete answer is kept for 3 hours', async (t) => {
    const { get, clock, cache } = await start(t);
    await get(WITH_LEAGUE);
    clock.advance({ minutes: 179 });
    assert.ok(cache.get(`players:data:${LEAGUE_ID}`));
    clock.advance({ minutes: 2 });
    assert.equal(cache.get(`players:data:${LEAGUE_ID}`), undefined);
  });
});

test('without storage the Scout team is shown but not kept', async (t) => {
  const answers = leagueAnswers();
  const { elements } = answers[`${DRAFT}/bootstrap-static`];
  const spare = { ...elements[8], id: 16, code: 5016, element_type: 2 };
  const { get } = await start(t, {
    answers: {
      [`${DRAFT}/bootstrap-static`]: { ...answers[`${DRAFT}/bootstrap-static`], elements: [...elements, spare] },
      [`${DRAFT}/league/${LEAGUE_ID}/element-status`]: {
        element_status: [...elements, spare].map(({ id }) => ({ element: id, owner: null, status: 'a' }))
      }
    }
  });
  const { status, body } = await get(`${LEAGUE}/scout-team`);
  assert.equal(status, 200);
  assert.deepEqual([body.next.event, body.next.xi.length], [3, 11]);
  assert.deepEqual([body.stored, body.history, body.season], [false, [], null]);
});

describe('the page itself', () => {
  test('the app, its scripts and the service worker', async (t) => {
    const { get } = await start(t);
    const page = await get('/');
    assert.equal(page.status, 200);
    assert.match(page.headers.get('content-type'), /^text\/html/);
    assert.match(page.text, /\/static\/app\.js/);

    const script = await get('/static/app.js');
    assert.equal(script.status, 200);
    assert.match(script.headers.get('content-type'), /javascript/);
    assert.equal((await get('/static/nothing-here.js')).status, 404);

    const worker = await get('/sw.js');
    assert.equal(worker.status, 200);
    assert.match(worker.headers.get('content-type'), /javascript/);
    assert.equal(worker.headers.get('cache-control'), 'no-cache', 'updates of the app must arrive at once');
  });

  test('files outside static are not served', async (t) => {
    const { get } = await start(t);
    for (const path of ['/static/..%2fpackage.json', '/static/%2e%2e/server/config.js', '/server/config.js', '/package.json']) {
      assert.equal((await get(path)).status >= 400, true, path);
    }
  });
});

test('development routes do not exist on the public deployment', async (t) => {
  const { get, upstream } = await start(t);
  for (const path of ['/api/cache/stats', '/api/debug/fixtures', '/api/debug/event/2/live', `/api/debug/entry/${ENTRY}/event/2`]) {
    const res = await get(path);
    assert.deepEqual([res.status, res.body], [404, { error: 'Not found' }], path);
  }
  assert.equal(upstream.requests.length, 0);
});
