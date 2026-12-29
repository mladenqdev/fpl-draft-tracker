import { importServer, logs } from './helpers/env.mjs';
import { installClock } from './helpers/clock.mjs';
import { DRAFT, FPL, inTime, serveFpl } from './helpers/server-upstream.mjs';
import assert from 'node:assert/strict';
import net from 'node:net';
import { describe, test } from 'node:test';

const { FPLDraftClient } = await importServer('api-client.js');
const { LeagueDataProcessor } = await importServer('data-processor.js');
const { cache } = await importServer('cache.js');

const NOW = '2026-10-05T12:00:00Z';
const HOUR = 3600;
const GAME = `${DRAFT}/game`;

function setup(t, answers = {}) {
  cache.flush();
  // Left behind by a test that failed while FPL was not answering
  cache.pending.clear();
  const clock = installClock(t, NOW);
  const upstream = serveFpl(t, { [`${DRAFT}/game`]: { current_event: 6 }, ...answers });
  return { clock, upstream, client: new FPLDraftClient() };
}

describe('what is asked of FPL and how long the answer is kept', () => {
  for (const [method, args, url, key, ttl] of [
    ['getBootstrapStatic', [], `${DRAFT}/bootstrap-static`, 'bootstrap:static', 24 * HOUR],
    ['getLeagueDetails', [77], `${DRAFT}/league/77/details`, 'league:77:details', HOUR],
    ['getTransactions', [77], `${DRAFT}/draft/league/77/transactions`, 'league:77:transactions:raw', HOUR],
    ['getDraftChoices', [77], `${DRAFT}/draft/77/choices`, 'league:77:draft-choices', 24 * HOUR],
    ['getElementStatus', [77], `${DRAFT}/league/77/element-status`, 'league:77:element-status', 15 * 60],
    ['getEntryHistory', [101], `${DRAFT}/entry/101/history`, 'entry:101:history:gw6:live', 5 * 60],
    ['getEntryEvent', [101, 6], `${DRAFT}/entry/101/event/6`, 'entry:101:event:6', 30],
    ['getEntryEvent', [101, 5], `${DRAFT}/entry/101/event/5`, 'entry:101:event:5', 24 * HOUR],
    ['getEventLive', [6], `${DRAFT}/event/6/live`, 'event:6:live', 30],
    ['getEventLive', [5], `${DRAFT}/event/5/live`, 'event:5:live', 24 * HOUR],
    ['getEventLive', [7], `${DRAFT}/event/7/live`, 'event:7:live', 30],
    ['getFplEventLive', [6], `${FPL}/event/6/live/`, 'fpl:event:6:live', 30],
    ['getGameStatus', [], `${DRAFT}/game`, 'game:status', 30],
    ['getFixtures', [], `${FPL}/fixtures/`, 'fixtures:all', 30],
    ['getFplBootstrap', [], `${FPL}/bootstrap-static/`, 'fpl:bootstrap', 24 * HOUR],
    ['getElementSummary', [9], `${DRAFT}/element-summary/9`, 'element-summary:9', 15 * 60]
  ]) {
    test(`${method}(${args}): ${url.replace('https://', '')} for ${ttl} s`, async (t) => {
      const { clock, upstream, client } = setup(t);
      const isGame = url === `${DRAFT}/game`;
      if (!isGame) upstream.answers[url] = { from: url };
      const answer = await client[method](...args);
      assert.deepEqual(answer, upstream.answers[url]);
      assert.equal(cache.get(key), answer);

      const asked = upstream.count(url);
      clock.advance({ seconds: ttl - 3 });
      await client[method](...args);
      assert.equal(upstream.count(url), asked, 'still kept');
      clock.advance({ seconds: 6 });
      await client[method](...args);
      assert.equal(upstream.count(url), asked + 1, 'asked again');
    });
  }

  test('before the season no gameweek counts as finished', async (t) => {
    const { client, clock, upstream } = setup(t, {
      [`${DRAFT}/game`]: { current_event: null }, [`${DRAFT}/event/1/live`]: { elements: {} }
    });
    await client.getEventLive(1);
    clock.advance({ minutes: 1 });
    await client.getEventLive(1);
    assert.equal(upstream.count(`${DRAFT}/event/1/live`), 2);
  });

  test('FPL is asked for JSON as a browser', async (t) => {
    const { client, upstream } = setup(t);
    await client.getGameStatus();
    const [{ method, headers }] = upstream.requests;
    assert.equal(method, 'GET');
    assert.equal(headers.Accept, 'application/json');
    assert.match(headers['User-Agent'], /^Mozilla/);
  });
});

describe('when FPL has trouble', () => {
  const URL = `${DRAFT}/league/77/details`;

  test('one failed request is repeated after 300 ms', async (t) => {
    const { client, upstream } = setup(t, { [URL]: { ok: true } });
    upstream.downOnce.add(URL);
    assert.deepEqual(await client.getLeagueDetails(77), { ok: true });
    assert.equal(upstream.count(URL), 2);
    assert.deepEqual(upstream.waits, [300]);
  });

  test('after the second failure the error is passed on', async (t) => {
    const { client, upstream } = setup(t);
    upstream.down.add(URL);
    await assert.rejects(client.getLeagueDetails(77), /503/);
    assert.equal(upstream.count(URL), 2);
  });

  test('a request without an answer is given up after 8 seconds and not repeated', async (t) => {
    const { client, clock, upstream } = setup(t, { [URL]: { ok: true } });
    upstream.hanging.add(URL);
    const first = client.getLeagueDetails(77);
    const second = client.getLeagueDetails(77);
    await upstream.waitingFor(1);
    clock.advance({ seconds: 7 });
    assert.equal(upstream.giveUp(), 0);
    clock.advance({ seconds: 1 });
    assert.equal(upstream.giveUp(), 1);
    await assert.rejects(inTime(first), /FPL did not answer in time/);
    await assert.rejects(inTime(second), /FPL did not answer in time/);
    assert.equal(upstream.count(URL), 1);
    assert.equal(cache.pending.size, 0, 'nobody waits for it any more');

    upstream.hanging.clear();
    assert.deepEqual(await client.getLeagueDetails(77), { ok: true });
  });

  test('so it is over a real connection', async (t) => {
    cache.flush();
    const sockets = [];
    const server = net.createServer((socket) => sockets.push(socket));
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    t.after(() => {
      sockets.forEach((socket) => socket.destroy());
      server.close();
    });
    const client = new FPLDraftClient();
    client.baseUrl = `http://127.0.0.1:${server.address().port}`;
    // The real axios code, in place of the fake every other test uses
    Object.assign(client.client.defaults, { adapter: 'http', proxy: false, timeout: client.client.defaults.timeout / 100 });
    await assert.rejects(inTime(client.getGameStatus()), /FPL did not answer in time/);
    assert.equal(sockets.length, 1);
  });

  test('the "game is updating" page is an error, not data', async (t) => {
    const { client, upstream } = setup(t, { [URL]: { ok: true } });
    upstream.updating.add(URL);
    await assert.rejects(client.getLeagueDetails(77), /FPL is updating/);
    upstream.updating.clear();
    assert.deepEqual(await client.getLeagueDetails(77), { ok: true }, 'the page was not cached');
  });

  test('so is an empty answer', async (t) => {
    const { client } = setup(t, { [URL]: null });
    await assert.rejects(client.getLeagueDetails(77), /FPL is updating/);
  });

  for (const [method, args, url] of [
    ['getEntryEvent', [101, 6], `${DRAFT}/entry/101/event/6`],
    ['getEventLive', [6], `${DRAFT}/event/6/live`],
    ['getFplEventLive', [6], `${FPL}/event/6/live/`],
    ['getFixtures', [], `${FPL}/fixtures/`],
    ['getElementSummary', [9], `${DRAFT}/element-summary/9`]
  ]) {
    test(`${method} serves the last good answer for a while`, async (t) => {
      const { client, clock, upstream } = setup(t, { [url]: { good: true } });
      await client[method](...args);
      upstream.down.add(url);
      clock.advance({ minutes: 55 });
      assert.deepEqual(await client[method](...args), { good: true });
      clock.advance({ minutes: 10 });
      await assert.rejects(client[method](...args));
    });
  }

  test('the last good points survive a failing /game', async (t) => {
    const url = `${DRAFT}/event/6/live`;
    const { client, clock, upstream } = setup(t, { [url]: { good: true } });
    await client.getEventLive(6);
    upstream.down.add(url).add(`${DRAFT}/game`);
    clock.advance({ minutes: 20 });
    assert.deepEqual(await client.getEventLive(6), { good: true });
  });

  test('live points load without knowing the gameweek, for 30 seconds', async (t) => {
    const url = `${DRAFT}/event/5/live`;
    const { client, clock, upstream } = setup(t, { [url]: { good: true } });
    upstream.down.add(`${DRAFT}/game`);
    assert.deepEqual(await client.getEventLive(5), { good: true });
    clock.advance({ seconds: 33 });
    await client.getEventLive(5);
    assert.equal(upstream.count(url), 2, 'not taken for a finished gameweek');
  });
});

describe('the current gameweek', () => {
  test('is the one FPL names, 0 before the first deadline', async (t) => {
    const { client, upstream } = setup(t);
    assert.equal(await client.getCurrentGameweek(), 6);
    cache.flush();
    upstream.answers[`${DRAFT}/game`] = { current_event: null };
    assert.equal(await client.getCurrentGameweek(), 0);
  });

  test('the status flips within a minute of FPL settling the gameweek', async (t) => {
    const { client, clock, upstream } = setup(t, { [GAME]: { current_event: 6, current_event_finished: false } });
    assert.equal((await client.getGameStatus()).current_event_finished, false);
    assert.deepEqual(await client.getGameweekState(), { current_gw: 6, finished: false });
    upstream.answers[GAME] = { current_event: 6, current_event_finished: true };
    clock.advance({ minutes: 1 });
    assert.deepEqual(await client.getGameweekState(), { current_gw: 6, finished: true });
    assert.equal((await client.getGameStatus()).current_event_finished, true);
  });

  test('a new gameweek is noticed within 30 seconds of the deadline', async (t) => {
    const { client, clock, upstream } = setup(t);
    await client.getCurrentGameweek();
    upstream.answers[GAME] = { current_event: 7 };
    clock.advance({ seconds: 31 });
    assert.equal(await client.getCurrentGameweek(), 7);
  });

  test('the number and the status never come from two different answers', async (t) => {
    const { client, clock, upstream } = setup(t, { [GAME]: { current_event: 6, current_event_finished: true } });
    await client.getGameStatus();
    clock.advance({ seconds: 20 });
    upstream.answers[GAME] = { current_event: 7, current_event_finished: false };
    assert.deepEqual(await client.getGameweekState(), { current_gw: 6, finished: true });
    clock.advance({ seconds: 11 });
    assert.deepEqual(await client.getGameweekState(), { current_gw: 7, finished: false });
  });

  test('a sweep over many gameweeks asks for it once', async (t) => {
    const gameweeks = [1, 2, 3, 4, 5, 6];
    const { client, upstream } = setup(t, Object.fromEntries(gameweeks.map((gw) => [`${DRAFT}/event/${gw}/live`, {}])));
    for (const gw of gameweeks) await client.getEventLive(gw);
    assert.equal(upstream.count(GAME), 1);
  });

  describe('while /game fails', () => {
    test('the last good answer is used for a day, asking again every 30 seconds', async (t) => {
      const { client, clock, upstream } = setup(t, { [GAME]: { current_event: 6, current_event_finished: true } });
      await client.getGameweekState();
      upstream.down.add(GAME);
      clock.advance({ minutes: 1 });
      const asked = upstream.count(GAME);
      for (let i = 0; i < 5; i++) assert.deepEqual(await client.getGameweekState(), { current_gw: 6, finished: true });
      assert.equal(upstream.count(GAME), asked + 2, 'one attempt and its repetition');
      clock.advance({ seconds: 31 });
      await client.getGameweekState();
      assert.equal(upstream.count(GAME), asked + 4);
      clock.advance({ hours: 24 });
      await assert.rejects(client.getGameweekState(), /503/);
    });

    test('getGameStatus does not hide it: writes to FPL are decided from it', async (t) => {
      const { client, clock, upstream } = setup(t);
      await client.getGameStatus();
      upstream.down.add(GAME);
      clock.advance({ minutes: 1 });
      await assert.rejects(client.getGameStatus(), /503/);
    });

    test('it is over as soon as anybody gets an answer', async (t) => {
      const { client, clock, upstream } = setup(t);
      await client.getGameweekState();
      upstream.down.add(GAME);
      clock.advance({ minutes: 1 });
      await client.getGameweekState();
      upstream.down.clear();
      upstream.answers[GAME] = { current_event: 7 };
      await client.getGameStatus();
      assert.equal(await client.getCurrentGameweek(), 7);
    });
  });
});

describe('deadlines', () => {
  const EVENTS = [
    { id: 6, deadline_time: '2026-10-02T17:30:00Z', waivers_time: '2026-10-01T17:30:00Z' },
    { id: 7, deadline_time: '2026-10-16T17:30:00Z', waivers_time: '2026-10-15T17:30:00Z' }
  ];
  const bootstrap = (events) => ({ [`${DRAFT}/bootstrap-static`]: { events } });

  for (const [shape, events] of [['a list', EVENTS], ['an object with data', { data: EVENTS }]]) {
    test(`of the current and the next gameweek, events as ${shape}`, async (t) => {
      const { client } = setup(t, bootstrap(events));
      assert.deepEqual(await client.getDeadlines(), {
        current_gw: 6, current_deadline: '2026-10-02T17:30:00Z', current_waivers: '2026-10-01T17:30:00Z',
        next_gw: 7, next_deadline: '2026-10-16T17:30:00Z', next_waivers: '2026-10-15T17:30:00Z'
      });
    });
  }

  test('unknown ones are null', async (t) => {
    const { client } = setup(t, { [`${DRAFT}/bootstrap-static`]: {}, [`${DRAFT}/game`]: { current_event: 38 } });
    assert.deepEqual(await client.getDeadlines(), {
      current_gw: 38, current_deadline: null, current_waivers: null, next_gw: 39, next_deadline: null, next_waivers: null
    });
  });
});

describe('the month a gameweek belongs to', () => {
  function inTimezone(t, zone) {
    const before = process.env.TZ;
    process.env.TZ = zone;
    t.after(() => {
      if (before === undefined) delete process.env.TZ;
      else process.env.TZ = before;
    });
  }
  const monthsOf = async (client) =>
    Object.fromEntries(
      Object.entries(await client.getGameweekDates()).map(([gw, d]) => [gw, `${d.month} ${d.monthNum} ${d.year}`])
    );
  const EVENTS = [
    { id: 9, deadline_time: '2026-10-24T10:00:00Z' },
    { id: 10, deadline_time: '2026-11-01T11:00:00Z' },
    { id: 20, deadline_time: '2027-01-02T11:00:00Z' },
    { id: 21 }
  ];

  for (const [shape, events] of [['a list', EVENTS], ['an object with data', { data: EVENTS }]]) {
    test(`is the month of its deadline, events as ${shape}`, async (t) => {
      inTimezone(t, 'UTC');
      const { client } = setup(t, { [`${DRAFT}/bootstrap-static`]: { events } });
      assert.deepEqual(await monthsOf(client), { 9: 'October 10 2026', 10: 'November 11 2026', 20: 'January 1 2027' });
      assert.equal((await client.getGameweekDates())[9].date.toISOString(), '2026-10-24T10:00:00.000Z');
    });
  }

  for (const zone of ['UTC', 'Pacific/Kiritimati', 'America/Los_Angeles']) {
    test(`around New Year the year follows the month on a server in ${zone}`, async (t) => {
      inTimezone(t, zone);
      const { client } = setup(t, {
        [`${DRAFT}/bootstrap-static`]: {
          events: [{ id: 19, deadline_time: '2026-12-31T23:30:00Z' }, { id: 20, deadline_time: '2027-01-01T00:30:00Z' }]
        }
      });
      assert.deepEqual(await monthsOf(client), { 19: 'December 12 2026', 20: 'January 1 2027' });
    });
  }

  test('without a calendar there are no months', async (t) => {
    const { client } = setup(t, { [`${DRAFT}/bootstrap-static`]: {} });
    assert.deepEqual(await client.getGameweekDates(), {});
  });

  test('late on the last evening it is still that month on a server in UTC', async (t) => {
    inTimezone(t, 'UTC');
    const { client } = setup(t, { [`${DRAFT}/bootstrap-static`]: { events: [{ id: 10, deadline_time: '2026-10-31T23:30:00Z' }] } });
    assert.deepEqual(await monthsOf(client), { 10: 'October 10 2026' });
  });

  // Production runs in UTC; a local run must not settle a month differently
  test('and on a server in Belgrade', async (t) => {
    inTimezone(t, 'Europe/Belgrade');
    const { client } = setup(t, { [`${DRAFT}/bootstrap-static`]: { events: [{ id: 10, deadline_time: '2026-10-31T23:30:00Z' }] } });
    assert.deepEqual(await monthsOf(client), { 10: 'October 10 2026' });
  });

  test('a deadline that is not a date is skipped', async (t) => {
    const { client } = setup(t, { [`${DRAFT}/bootstrap-static`]: { events: [{ id: 10, deadline_time: 'to be decided' }] } });
    assert.deepEqual(Object.keys(await client.getGameweekDates()), []);
  });
});

describe('players and clubs', () => {
  const mainPlayer = (fields) => ({ id: 1, code: 501, web_name: 'One', team: 1, element_type: 3, ...fields });

  test('are looked up by id', async (t) => {
    const { client } = setup(t, {
      [`${DRAFT}/bootstrap-static`]: { elements: [{ id: 5, web_name: 'Five' }], teams: [{ id: 2, short_name: 'CHE' }] },
      [`${FPL}/bootstrap-static/`]: { elements: [mainPlayer({ id: 8, form: '1.0' })] }
    });
    assert.deepEqual(await client.getPlayersMap(), { 5: { id: 5, web_name: 'Five' } });
    assert.deepEqual(await client.getTeamsMap(), { 2: { id: 2, short_name: 'CHE' } });
    assert.deepEqual(await client.getFplPlayersMap(), { 8: { web_name: 'One', team: 1 } });
  });

  test('are empty when FPL sends none', async (t) => {
    const { client } = setup(t, { [`${DRAFT}/bootstrap-static`]: {}, [`${FPL}/bootstrap-static/`]: {} });
    assert.deepEqual(await client.getPlayersMap(), {});
    assert.deepEqual(await client.getTeamsMap(), {});
    assert.deepEqual(await client.getFplPlayersMap(), {});
    assert.deepEqual(await client.getEpNextByCode(), {});
    assert.deepEqual(await client.getExpectedPointsMap(), {});
    assert.deepEqual(await client.getAllPlayersData(), []);
  });

  test('expected points by player code, skipping players without any', async (t) => {
    const { client } = setup(t, {
      [`${FPL}/bootstrap-static/`]: {
        elements: [mainPlayer({ ep_next: '4.5' }), mainPlayer({ code: 502, ep_next: '0.0' }), mainPlayer({ code: 503, ep_next: null })]
      }
    });
    assert.deepEqual(await client.getEpNextByCode(), { 501: 4.5, 502: 0 });
  });

  test('expected points with form and news, as numbers', async (t) => {
    const { client } = setup(t, {
      [`${FPL}/bootstrap-static/`]: {
        elements: [
          mainPlayer({ ep_next: '4.5', ep_this: '3.0', form: '2.5', news: 'Knock', chance_of_playing_next_round: 75 }),
          { id: 2, team: 3 }
        ]
      }
    });
    assert.deepEqual(await client.getExpectedPointsMap(), {
      1: { epNext: 4.5, epThis: 3, code: 501, webName: 'One', team: 1, form: 2.5, news: 'Knock', chanceOfPlaying: 75 },
      2: { epNext: 0, epThis: 0, code: null, webName: '', team: 3, form: 0, news: '', chanceOfPlaying: undefined }
    });
  });

  test('the player table: numbers per 90 minutes, best expected points first', async (t) => {
    const { client } = setup(t, {
      [`${FPL}/bootstrap-static/`]: {
        teams: [{ id: 1, name: 'Arsenal', short_name: 'ARS' }],
        elements: [
          { id: 2, ep_next: '1.0', expected_goals: '0.30' },
          mainPlayer({
            ep_next: '6.0', form: '5.0', first_name: 'First', second_name: 'One', news: 'Knock',
            chance_of_playing_next_round: 50, total_points: 40, minutes: 180, expected_goals: '1.00',
            expected_assists: '0.50', expected_goal_involvements: '1.50', expected_goals_conceded: '3.00',
            defensive_contribution_per_90: '9.5'
          })
        ]
      }
    });
    const [best, other] = await client.getAllPlayersData();
    assert.deepEqual(best, {
      id: 1, code: 501, name: 'One', full_name: 'First One', team: 'ARS', team_name: 'Arsenal', position: 'MID',
      position_id: 3, ep_next: 6, form: 5, news: 'Knock', chance_of_playing: 50, total_points: 40, minutes: 180,
      expected_goals_per_90: 0.5, expected_assists_per_90: 0.25, expected_goal_involvements_per_90: 0.75,
      expected_goals_conceded_per_90: 1.5, defensive_contributions_per_90: 9.5,
      expected_goals: 1, expected_assists: 0.5, expected_goal_involvements: 1.5, expected_goals_conceded: 3
    });
    assert.deepEqual([other.id, other.name, other.team, other.position, other.code, other.minutes], [2, '', '', '', null, 0]);
    assert.equal(other.expected_goals_per_90, 0.3, 'no division by zero minutes');
  });

  test('one match is found in the list of all of them, or is null', async (t) => {
    const { client, upstream } = setup(t, { [`${FPL}/fixtures/`]: [{ id: 7 }, { id: 8, minutes: 90 }] });
    assert.deepEqual(await client.getFixtureStats(8), { id: 8, minutes: 90 });
    assert.equal(await client.getFixtureStats(99), null);
    assert.equal(upstream.count(`${FPL}/fixtures/`), 1);
  });
});

describe('who owns whom', () => {
  const ENTRIES = [{ entry_id: 101, entry_name: 'Alpha', player_first_name: 'Ana', player_last_name: 'One' }];
  const ownership = (t, { status, draft, main }) =>
    setup(t, {
      [`${DRAFT}/league/77/element-status`]: { element_status: status },
      [`${DRAFT}/league/77/details`]: { league_entries: ENTRIES },
      [`${DRAFT}/bootstrap-static`]: { elements: draft },
      [`${FPL}/bootstrap-static/`]: { elements: main }
    }).client.getOwnedPlayersInLeague(77);
  const alpha = { entry_id: 101, entry_name: 'Alpha', manager: 'Ana One' };

  test('Draft players are translated to the main game by name and club', async (t) => {
    const { ownedFplIds, ownedBy } = await ownership(t, {
      status: [{ element: 1, owner: 101 }, { element: 2, owner: null }, { element: 3 }],
      draft: [{ id: 1, web_name: 'One ', team: 1 }, { id: 2, web_name: 'Two', team: 1 }, { id: 3, web_name: 'Three', team: 1 }],
      main: [{ id: 81, web_name: 'ONE', team: 2 }, { id: 82, web_name: 'ONE', team: 1 }, { id: 83, web_name: 'Two', team: 1 }]
    });
    assert.deepEqual([...ownedFplIds], [82]);
    assert.deepEqual(ownedBy, { 82: alpha });
  });

  test('a player only one of the games has is skipped and logged', async (t) => {
    const { ownedFplIds } = await ownership(t, {
      status: [{ element: 1, owner: 101 }, { element: 404, owner: 101 }],
      draft: [{ id: 1, web_name: 'Newcomer', team: 1 }],
      main: [{ id: 81, web_name: '', team: 1 }]
    });
    assert.equal(ownedFplIds.size, 0);
    assert.ok(logs.some((line) => line.includes('Could not map: Newcomer')));
  });

  test('a player whose owner left the league is still taken', async (t) => {
    const { ownedFplIds, ownedBy } = await ownership(t, {
      status: [{ element: 1, owner: 999 }], draft: [{ id: 1, web_name: 'One', team: 1 }], main: [{ id: 81, web_name: 'One', team: 1 }]
    });
    assert.deepEqual([...ownedFplIds], [81]);
    assert.deepEqual(ownedBy, {});
  });

  // Both feeds carry the permanent player code. By name and club the last of
  // two namesakes would win.
  const TWINS = {
    draft: [{ id: 1, code: 501, web_name: 'Twin', team: 1 }, { id: 2, code: 502, web_name: 'Twin', team: 1 }],
    main: [
      { id: 81, code: 501, web_name: 'Twin', team: 1, ep_next: '6.0' },
      { id: 82, code: 502, web_name: 'Twin', team: 1, ep_next: '1.0' }
    ]
  };
  test('of two namesakes at one club the right one is taken', async (t) => {
    const { ownedFplIds } = await ownership(t, { status: [{ element: 1, owner: 101 }], ...TWINS });
    assert.deepEqual([...ownedFplIds], [81]);
  });

  test('a code is never overruled by the name, which only stands in for a missing code', async (t) => {
    const status = [{ element: 1, owner: 101 }, { element: 2, owner: 101 }];
    const { ownedFplIds } = await ownership(t, {
      status,
      draft: [{ id: 1, code: 501, web_name: 'Renamed', team: 1 }, { id: 2, code: 502, web_name: 'Gone', team: 1 }],
      main: [{ id: 81, code: 501, web_name: 'New Name', team: 3 }, { id: 82, code: 999, web_name: 'Gone', team: 1 }]
    });
    assert.deepEqual([...ownedFplIds], [81], 'player 2 has another code there, so he is not the same man');

    for (const missingIn of ['draft', 'main']) {
      const player = (id, side) => ({ id, web_name: 'One', team: 1, ...(side !== missingIn && { code: 501 }) });
      const byName = await ownership(t, { status, draft: [player(1, 'draft')], main: [player(81, 'main')] });
      assert.deepEqual([...byName.ownedFplIds], [81], `no code in the ${missingIn} game`);
    }
  });

  test('and predictions use his expected points', async (t) => {
    const { client } = setup(t, {
      [`${DRAFT}/league/77/details`]: { league_entries: ENTRIES },
      [`${DRAFT}/bootstrap-static`]: { elements: TWINS.draft, teams: [] },
      [`${FPL}/bootstrap-static/`]: { elements: TWINS.main },
      [`${DRAFT}/entry/101/event/6`]: { picks: [{ element: 1, position: 1 }] }
    });
    const { entries } = await new LeagueDataProcessor(client).getPredictions(77);
    assert.equal(entries[0].predicted_points, 6);
  });
});
