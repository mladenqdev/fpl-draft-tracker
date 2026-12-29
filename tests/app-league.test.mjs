import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, test } from 'node:test';
import { ANA, STANDINGS, monthlyData } from './helpers/app-fixtures.mjs';
import { deferred, loadApp, plain, reply, settle } from './helpers/app.mjs';

const HOME = '390';
const GUEST = '555';
const MONTHS = monthlyData({ points: (id) => 200 - id, finalised: 2 });

const named = (name) => STANDINGS.map((s) => ({ ...s, entry_name: `${name} ${s.rank}` }));

/** The four answers loadLeague needs, for one league */
const league = (id, name, overrides = {}) => ({
  [`/api/league/${id}/info`]: { name },
  [`/api/league/${id}/standings`]: named(name),
  [`/api/league/${id}/monthly`]: MONTHS,
  '/api/gameweek/current': { current_gameweek: 18 },
  ...overrides
});

function leagueWorld(t, { fetch = {}, storage = {}, fields = {} } = {}) {
  const world = loadApp(t, { fetch, storage });
  const app = world.app({ homeLeagueId: HOME, ...fields });
  // What the open tab loads next is tested on its own
  const next = world.spy(app, 'loadCurrentTabData');
  const load = (id) => {
    app.leagueInput.value = id;
    return app.loadLeague();
  };
  return { world, app, load, next };
}

const has = (world, selector, name) => world.$(selector).classList.contains(name);

describe('loading a league', () => {
  test('shows its name, gameweek, table and months, and remembers it', async (t) => {
    const { world, load, next } = leagueWorld(t, { fetch: league(HOME, 'Friends') });
    await load(` ${HOME} `);
    assert.equal(world.$('#leagueName').text, 'Friends');
    assert.equal(world.$('#currentGw').text, 'GW 18');
    assert.equal(has(world, '#leagueInfo', 'hidden'), false);
    assert.equal(world.$$('#standingsBody tr').length, 3);
    assert.equal(world.$$('.monthly-card').length, 1);
    assert.equal(has(world, '#loadingOverlay', 'hidden'), true);
    assert.deepEqual(world.localStorage.all(), {
      fpl_league_id: HOME,
      fpl_recent_leagues: JSON.stringify([{ id: HOME, name: 'Friends' }])
    });
    assert.equal(next.length, 1);
  });

  test('refuses an empty or a non-numeric id without asking the server', async (t) => {
    const { world, load } = leagueWorld(t);
    await load('  ');
    assert.equal(world.$('#errorMessage').text, 'Please enter a league ID');
    for (const id of ['3902d2d2', '-1', '3 9', 'abc']) {
      await load(id);
      assert.equal(world.$('#errorMessage').text, 'League ID must be a number');
    }
    assert.deepEqual(world.requests, []);
  });

  test('hides the first-visit chooser', async (t) => {
    const { world, app, load } = leagueWorld(t, { fetch: league(HOME, 'Friends') });
    app.renderLeagueChooser();
    assert.equal(has(world, 'body', 'choosing-league'), true);
    await load(HOME);
    assert.equal(has(world, 'body', 'choosing-league'), false);
    assert.equal(has(world, '#leagueChooser', 'hidden'), true);
  });

  test('before the season the gameweek is a dash', async (t) => {
    const { world, load } = leagueWorld(t, { fetch: league(HOME, 'Friends', { '/api/gameweek/current': { current_gameweek: 0 } }) });
    await load(HOME);
    assert.equal(world.$('#currentGw').text, 'GW -');
  });

  test('forgets everything that belonged to the league before', async (t) => {
    const { app, load } = leagueWorld(t, { fetch: league(HOME, 'Friends') });
    const scout = (app.scoutTeam = { data: {} });
    Object.assign(app, {
      benchData: {}, benchDataLoaded: true, predictionsData: {}, predictionsDataLoaded: true,
      draftData: {}, draftDataLoaded: true, raceData: {}, raceDataLoaded: true, raceLoad: {},
      transfersData: {}, transfersDataLoaded: true, transfersManagerFilter: ANA,
      playerDataCache: { all: {} }, playerCardCache: { 1: {} }
    });
    app.liveRaceState.highlight = ANA;
    await load(HOME);
    for (const name of ['benchData', 'predictionsData', 'draftData', 'raceData', 'raceLoad', 'transfersData', 'transfersManagerFilter']) {
      assert.equal(app[name], null, name);
    }
    for (const name of ['benchDataLoaded', 'predictionsDataLoaded', 'draftDataLoaded', 'raceDataLoaded', 'transfersDataLoaded']) {
      assert.equal(app[name], false, name);
    }
    assert.deepEqual([plain(app.playerDataCache), plain(app.playerCardCache)], [{}, {}]);
    assert.equal(app.liveRaceState.highlight, null);
    assert.notEqual(app.scoutTeam, scout);
    assert.deepEqual(plain(app.scoutTeam), {});
  });
});

describe('when loading a league fails', () => {
  test('the reason from the server is shown and nothing is remembered', async (t) => {
    const { world, load, next } = leagueWorld(t, {
      fetch: league(HOME, 'Friends', { [`/api/league/${HOME}/standings`]: reply(503, { error: 'FPL is updating' }) })
    });
    await load(HOME);
    assert.equal(world.$('#errorMessage').text, 'FPL is updating');
    assert.equal(has(world, '#errorToast', 'hidden'), false);
    assert.deepEqual(world.localStorage.all(), {});
    assert.equal(has(world, '#loadingOverlay', 'hidden'), true);
    // Games and Player Data work without a league
    assert.equal(next.length, 1);
  });

  test('without a reason it suggests checking the id', async (t) => {
    const { world, load } = leagueWorld(t, { fetch: league(HOME, 'Friends', { [`/api/league/${HOME}/info`]: reply(500, '<html>') }) });
    await load(HOME);
    assert.match(world.$('#errorMessage').text, /Check if the league ID is correct/);
  });

  for (const [what, body] of [['an object in place of a reason', { error: { code: '504', message: 'x' } }], ['nothing at all', null]]) {
    test(`${what} from the hosting platform is not shown`, async (t) => {
      const { world, load } = leagueWorld(t, { fetch: league(HOME, 'Friends', { [`/api/league/${HOME}/standings`]: reply(504, body) }) });
      await load(HOME);
      assert.equal(world.$('#errorMessage').text, 'Failed to load league data. Check if the league ID is correct.');
    });
  }

  test('the message goes away after five seconds, counted from the last one', (t) => {
    const { world, app } = leagueWorld(t);
    app.showError('first');
    world.clock.tick(3000);
    app.showError('second');
    world.clock.tick(3000);
    assert.equal(has(world, '#errorToast', 'hidden'), false);
    world.clock.tick(2000);
    assert.equal(has(world, '#errorToast', 'hidden'), true);
  });

  for (const [what, answer, message] of [
    ['a refusal', reply(503, { error: 'FPL is updating' }), 'FPL is updating'],
    ['an error body with status 200', reply(200, { error: 'Too many requests' }), 'Too many requests']
  ]) {
    test(`the previous league stays, all of it, after ${what}`, async (t) => {
      const { world, app, load } = leagueWorld(t, {
        fetch: { ...league(GUEST, 'Guests'), ...league(HOME, 'Friends', { [`/api/league/${HOME}/standings`]: answer }) }
      });
      await load(GUEST);
      const bench = {};
      Object.assign(app, { benchData: bench, benchDataLoaded: true, liveEntryId: ANA, playerDataCache: { all: bench } });
      const session = app.leagueSession;
      await load(HOME);
      assert.equal(world.$('#errorMessage').text, message);
      assert.match(world.$('#standingsBody').text, /Guests 1/);
      assert.equal(world.$('#leagueName').text, 'Guests');
      assert.deepEqual([app.leagueId, app.isHomeLeague, app.liveEntryId, app.benchDataLoaded], [GUEST, false, ANA, true]);
      assert.equal(has(world, 'body', 'guest-league'), true);
      assert.equal(app.benchData, bench);
      assert.equal(app.playerDataCache.all, bench);
      assert.equal(app.leagueSession, session, 'answers for the league still open must keep counting');
      assert.equal(world.localStorage.getItem('fpl_league_id'), GUEST);
    });
  }

  test('nothing changes while the next league is on its way', async (t) => {
    const slow = deferred();
    const { world, app, load } = leagueWorld(t, {
      fetch: { ...league(HOME, 'Friends'), ...league(GUEST, 'Guests', { [`/api/league/${GUEST}/info`]: () => slow.promise }) }
    });
    await load(HOME);
    const loading = load(GUEST);
    await settle();
    assert.deepEqual([app.leagueId, app.isHomeLeague, has(world, 'body', 'guest-league')], [HOME, true, false]);
    slow.resolve({ name: 'Guests' });
    await loading;
    assert.deepEqual([app.leagueId, app.isHomeLeague, has(world, 'body', 'guest-league')], [GUEST, false, true]);
  });

  test('with no league open yet the tabs still get the id: they may load without the table', async (t) => {
    const { app, load } = leagueWorld(t, { fetch: league(GUEST, 'Guests', { [`/api/league/${GUEST}/info`]: reply(500, {}) }) });
    await load(GUEST);
    assert.deepEqual([app.leagueId, app.isHomeLeague, app.standingsData], [GUEST, false, null]);
  });
});

describe('when only the monthly points fail', () => {
  for (const [what, answer, message] of [
    ['with an error from the server', reply(502, { error: 'Could not load every manager.' }), 'Could not load every manager.'],
    ['with a page instead of data', reply(502, '<html>'), 'Monthly points could not be loaded.'],
    ['with an error body and status 200', reply(200, { error: 'Too many requests' }), 'Too many requests'],
    ['with a list but a status that says it failed', reply(500, MONTHS), 'Monthly points could not be loaded.']
  ]) {
    test(`${what}, the standings stay and no cash is shown`, async (t) => {
      const { world, app, load } = leagueWorld(t, { fetch: league(HOME, 'Friends', { [`/api/league/${HOME}/monthly`]: answer }) });
      await load(HOME);
      assert.equal(app.monthlyData, null);
      assert.equal(app.monthlyError, message);
      assert.equal(world.$$('#standingsBody tr').length, 3);
      assert.deepEqual(world.$$('#standingsBody .cash-cell').map((c) => c.text), ['n/a', 'n/a', 'n/a']);
      assert.match(world.$('#cashNotice').text, /Cash is unavailable: the monthly points did not load/);
      assert.equal(has(world, '#cashNotice', 'hidden'), false);
      assert.match(world.$('#monthlyContainer').text, /Cash is hidden until the points load/);
    });
  }

  test('a real zero stays a dash and has no notice', async (t) => {
    const { world, load } = leagueWorld(t, { fetch: league(HOME, 'Friends', { [`/api/league/${HOME}/monthly`]: [] }) });
    await load(HOME);
    assert.deepEqual(world.$$('#standingsBody .cash-cell').map((c) => c.text), ['–', '–', '–']);
    assert.equal(has(world, '#cashNotice', 'hidden'), true);
    assert.equal(world.$('#cashNotice').text, '');
  });

  for (const place of ['#cashNotice', '#monthlyContainer']) {
    test(`Try again in ${place} asks only for the months, once per tap`, async (t) => {
      const answers = [reply(502, {}), reply(429, { error: 'Too many requests' }), MONTHS];
      const { world, load } = leagueWorld(t, { fetch: league(HOME, 'Friends', { [`/api/league/${HOME}/monthly`]: () => answers.shift() }) });
      await load(HOME);
      const before = world.requests.length;
      world.$(`${place} button`).click();
      world.$(`${place} button`).click();
      await settle();
      assert.match(world.$('#monthlyContainer').text, /^Too many requests/);
      world.$(`${place} button`).click();
      await settle();
      assert.deepEqual(world.requests.slice(before).map((r) => r.url), Array(2).fill(`/api/league/${HOME}/monthly`));
      assert.equal(world.$$('#standingsBody .cash-cell')[0].text, '+3.500');
      assert.equal(has(world, '#cashNotice', 'hidden'), true);
      assert.equal(world.$$('.monthly-card').length, 1);
    });
  }

  test('months asked for again do not end up in the league opened meanwhile', async (t) => {
    const slow = deferred();
    const answers = [reply(502, {}), slow.promise];
    const { world, app, load } = leagueWorld(t, {
      fetch: {
        ...league(HOME, 'Friends', { [`/api/league/${HOME}/monthly`]: () => answers.shift() }),
        ...league(GUEST, 'Guests', { [`/api/league/${GUEST}/monthly`]: [] })
      }
    });
    await load(HOME);
    world.$('#cashNotice button').click();
    await load(GUEST);
    slow.resolve(MONTHS);
    await settle();
    assert.deepEqual(plain(app.monthlyData), []);
  });

  test('the next successful load clears the error', async (t) => {
    let broken = true;
    const { world, app, load } = leagueWorld(t, {
      fetch: league(HOME, 'Friends', { [`/api/league/${HOME}/monthly`]: () => (broken ? reply(502, {}) : MONTHS) })
    });
    await load(HOME);
    broken = false;
    await load(HOME);
    assert.equal(app.monthlyError, null);
    assert.equal(world.$$('#standingsBody .cash-cell')[0].text, '+3.500');
  });
});

describe('switching leagues quickly', () => {
  /** League A answers when told to, league B at once */
  const race = (t, fields) => {
    const slow = deferred();
    const answers = { ...league('1', 'Slow'), ...league('2', 'Fast') };
    const made = leagueWorld(t, {
      fields,
      fetch: async ({ url }) => {
        if (url.startsWith('/api/league/1/')) await slow.promise;
        return answers[url];
      }
    });
    return { ...made, slow };
  };

  test('a slow answer for the first league does not replace the second', async (t) => {
    const { world, load, slow, next } = race(t);
    const first = load('1');
    await load('2');
    slow.resolve();
    await first;
    assert.equal(world.$('#leagueName').text, 'Fast');
    assert.match(world.$('#standingsBody').text, /Fast 1/);
    assert.equal(world.localStorage.getItem('fpl_league_id'), '2');
    assert.equal(world.localStorage.getItem('fpl_recent_leagues'), JSON.stringify([{ id: '2', name: 'Fast' }]));
    assert.equal(next.length, 1);
  });

  test('the spinner stays until the league that was asked for last is there', async (t) => {
    const { world, load, slow } = race(t);
    const fast = load('2');
    const second = load('1');
    await fast;
    assert.equal(has(world, '#loadingOverlay', 'hidden'), false);
    slow.resolve();
    await second;
    assert.equal(has(world, '#loadingOverlay', 'hidden'), true);
  });

  test('a late failure of the first league shows no error', async (t) => {
    const { world, load, slow } = race(t);
    const first = load('1');
    await load('2');
    slow.reject(new Error('timeout'));
    await first;
    assert.equal(has(world, '#errorToast', 'hidden'), true);
  });

  for (const [loader, path, field] of [
    ['loadBenchData', 'bench', 'benchData'],
    ['loadDraftData', 'draft', 'draftData'],
    ['loadTransfersData', 'transactions', 'transfersData'],
    ['loadTeamPredictionsData', 'predictions', 'predictionsData']
  ]) {
    test(`a slow ${path} answer for the first league does not end up in the second`, async (t) => {
      const slow = deferred();
      const { app, load } = leagueWorld(t, { fetch: { ...league('2', 'Second'), [`/api/league/1/${path}`]: () => slow.promise } });
      app.leagueId = '1';
      const loading = app[loader]();
      await load('2');
      slow.resolve({ from: 'league 1' });
      await loading;
      assert.equal(app[field], null);
      assert.equal(app[`${field}Loaded`], false);
    });

    test(`nor does its late failure (${path})`, async (t) => {
      const slow = deferred();
      const { world, app, load } = leagueWorld(t, {
        fetch: { ...league('2', 'Second'), [`/api/league/1/${path}`]: () => slow.promise, [`/api/league/2/${path}`]: {} }
      });
      app.leagueId = '1';
      const loading = app[loader]();
      await load('2');
      assert.equal(app.leagueId, '2');
      await app[loader]();
      slow.resolve(reply(500, { error: 'too late' }));
      await loading;
      assert.equal(world.$('.load-error'), null);
      assert.equal(app[`${field}Loaded`], true);
    });
  }

  // Same cause: who owns whom would come from the other league
  test('a slow player list for the first league does not end up in the second', async (t) => {
    const slow = deferred();
    const { app, load } = leagueWorld(t, {
      fetch: { ...league('2', 'Second'), '/api/players/data?league_id=1': () => slow.promise }
    });
    app.leagueId = '1';
    const loading = app.loadPlayerData();
    await load('2');
    slow.resolve({ next_gw: 19, players: [], owned_player_ids: [1] });
    await loading;
    assert.equal(app.playerDataCache.all, undefined);
    assert.equal(app.playerData, null);
  });

  test('players found before the switch are not searched after it', async (t) => {
    const { app, load } = leagueWorld(t, { fetch: { ...league('1', 'First'), ...league('2', 'Second') } });
    await load('1');
    app.playerData = { players: [], owned_player_ids: [1] };
    await load('2');
    assert.equal(app.playerData, null);
  });

  test('a slow live team of the first league is not drawn in the second', async (t) => {
    const slow = deferred();
    const { world, app, load } = leagueWorld(t, {
      fetch: { ...league('1', 'First'), ...league('2', 'Second'), [`/api/league/1/live/${ANA}`]: () => slow.promise },
      fields: { currentTab: 'live' }
    });
    await load('1');
    app.liveEntryId = ANA;
    app.renderLiveTeamSelector();
    const loading = app.loadLiveData();
    await load('2');
    slow.resolve({ starting_xi: [], bench: [], live_status: { has_fixtures_scheduled: true, live: true } });
    await loading;
    assert.equal(app.liveData, null);
    assert.deepEqual(world.clock.pending(), []);
  });

  test('entering a league stops the refresh of the live team before and forgets its points', async (t) => {
    const { world, app, load } = leagueWorld(t, { fetch: { ...league('1', 'First'), ...league('2', 'Second') } });
    await load('1');
    Object.assign(app, {
      currentTab: 'live',
      liveEntryId: ANA,
      liveData: { live_status: { has_fixtures_scheduled: true, live: true } },
      lastLivePoints: { 1: 5 }
    });
    app.scheduleLivePolling();
    assert.equal(world.clock.pending().length, 1);
    await load('2');
    assert.deepEqual(world.clock.pending(), []);
    assert.equal(app.liveData, null);
    assert.deepEqual(plain(app.lastLivePoints), {});
  });

  test('reloading the same league keeps the team on Live', async (t) => {
    const { app, load } = leagueWorld(t, { fetch: league('1', 'First') });
    await load('1');
    app.liveEntryId = ANA;
    await load('1');
    assert.equal(app.liveEntryId, ANA);
  });

  test('the Live tab does not keep showing a team of the league before', async (t) => {
    const { world, app, load } = leagueWorld(t, { fetch: league('2', 'Second', { '/api/league/2/standings': [{ ...STANDINGS[0], entry_id: 777 }] }) });
    app.liveEntryId = ANA;
    await load('2');
    world.spy(app, 'loadLiveData', 'syncPushTeam', 'syncFplLink');
    app.initLiveTab();
    assert.notEqual(app.liveEntryId, ANA);
  });

  test('the race chart of the first league is dropped when it comes late', async (t) => {
    const slow = deferred();
    const { app, load } = leagueWorld(t, { fetch: { ...league('2', 'Second'), '/api/league/1/story': () => slow.promise } });
    app.leagueId = '1';
    const loading = app.loadRaceData();
    await load('2');
    slow.resolve({ gws: [1], series: [] });
    await loading;
    assert.equal(app.raceData, null);
    assert.equal(app.raceDataLoaded, false);
  });
});

describe('home and guest leagues', () => {
  test('the league from the server settings is home, any other is a guest', async (t) => {
    const { world, app, load } = leagueWorld(t, { fetch: { ...league(HOME, 'Friends'), ...league(GUEST, 'Guests') } });
    await load(GUEST);
    assert.equal(app.isHomeLeague, false);
    assert.equal(has(world, 'body', 'guest-league'), true);
    await load(HOME);
    assert.equal(app.isHomeLeague, true);
    assert.equal(has(world, 'body', 'guest-league'), false);
  });

  test('without a home league in the settings every league is home', async (t) => {
    const { app, load } = leagueWorld(t, { fetch: league(GUEST, 'Guests'), fields: { homeLeagueId: '' } });
    await load(GUEST);
    assert.equal(app.isHomeLeague, true);
  });

  test('the styles hide cash and Legacy for guests', () => {
    const css = readFileSync(new URL('../static/styles.css', import.meta.url), 'utf8');
    const hidden = [...css.matchAll(/([^{}]*\.guest-league[^{}]*)\{([^}]*)\}/g)].filter(([, , body]) => /display:\s*none/.test(body)).map(([, s]) => s).join(' ');
    for (const part of ['.col-cash', '.cash-cell', '[data-subtab="legacy"]']) assert.ok(hidden.includes(part), part);
  });

  test('a guest league leaves Legacy and the FPL segments', async (t) => {
    const { world, app, load } = leagueWorld(t, {
      fetch: { ...league(GUEST, 'Guests'), [`/api/league/${GUEST}/story`]: { series: [] } },
      fields: { currentTab: 'live', currentLiveSubTab: 'pick', currentStandingsSubTab: 'legacy', standingsData: STANDINGS, fplLink: { entryId: ANA } }
    });
    await load(GUEST);
    await settle();
    assert.equal(app.currentStandingsSubTab, 'season');
    assert.equal(app.currentLiveSubTab, 'live');
    assert.equal(world.window.location.hash, '#live');
    assert.equal(app.fplLink.entryId, null);
  });
});

describe('recent leagues', () => {
  const recents = (world) => JSON.parse(world.localStorage.getItem('fpl_recent_leagues'));

  test('are kept newest first, without repeats, four at most', (t) => {
    const { world, app } = leagueWorld(t);
    for (const id of ['1', '2', '3', '2', '4', '5']) app._rememberLeague(id, `L${id}`);
    assert.deepEqual(recents(world).map((l) => l.id), ['5', '4', '2', '3']);
  });

  test('keep the known name when none is given', (t) => {
    const { world, app } = leagueWorld(t);
    app._rememberLeague('1', 'One');
    app._rememberLeague('1');
    app._rememberLeague('2');
    assert.deepEqual(recents(world), [{ id: '2', name: null }, { id: '1', name: 'One' }]);
  });

  test('can be forgotten one by one', (t) => {
    const { world, app } = leagueWorld(t);
    app._rememberLeague('1', 'One');
    app._rememberLeague('2', 'Two');
    app._forgetLeague('1');
    assert.deepEqual(recents(world), [{ id: '2', name: 'Two' }]);
  });

  test('survive broken storage', (t) => {
    for (const broken of ['{not json', '"text"', '{"id":1}', 'null']) {
      const { app } = leagueWorld(t, { storage: { fpl_recent_leagues: broken } });
      assert.deepEqual(plain(app._recentLeagues()), []);
    }
    const { app } = leagueWorld(t);
    app._rememberLeague('1', 'One');
    assert.equal(app._recentLeagues().length, 1);
  });

  const chipsFor = (t, list, leagueId, fetch) => {
    const made = leagueWorld(t, { fetch, storage: { fpl_recent_leagues: JSON.stringify(list) }, fields: { leagueId } });
    made.app.renderLeagueChips();
    return { ...made, chips: () => made.world.$$('.league-chip') };
  };
  const TWO = [{ id: GUEST, name: 'Guests' }, { id: HOME, name: 'Friends' }];

  test('show as chips from two on, home first, and the open one cannot be removed', (t) => {
    const { chips } = chipsFor(t, TWO, GUEST);
    assert.deepEqual(chips().map((c) => c.text), ['Friends×', 'Guests']);
    assert.deepEqual(chips().map((c) => c.classList.contains('active')), [false, true]);
    const one = chipsFor(t, TWO.slice(0, 1), GUEST);
    assert.equal(one.chips().length, 0);
    assert.equal(has(one.world, '#leagueChips', 'hidden'), true);
  });

  test('never show the home league to someone who has not opened it', (t) => {
    const { chips } = chipsFor(t, [{ id: GUEST, name: 'Guests' }, { id: '7', name: null }], GUEST);
    assert.deepEqual(chips().map((c) => c.text), ['Guests', 'League 7×']);
  });

  test('a chip switches the league, its × only removes it', async (t) => {
    const { world, app, chips } = chipsFor(t, TWO, GUEST, league(HOME, 'Friends'));
    chips()[1].click();
    assert.deepEqual(world.requests, []);
    chips()[0].click();
    await settle();
    assert.equal(app.leagueId, HOME);
    chips()[1].querySelector('.chip-remove').click();
    assert.deepEqual(recents(world).map((l) => l.id), [HOME]);
    assert.equal(app.leagueId, HOME);
  });
});

describe('the first request of a visit', () => {
  const config = { home_league_id: 390, vapid_public_key: 'k', push_enabled: true, fpl_link: { enabled: true } };
  const start = async (t, options) => {
    const world = loadApp(t, options);
    const app = world.app();
    const loads = world.spy(app, 'loadLeague');
    await app.checkConfig();
    return { world, app, loads };
  };

  test('opens the league used last on this device', async (t) => {
    const { app, loads } = await start(t, { fetch: { '/api/config': config }, storage: { fpl_league_id: GUEST } });
    assert.equal(app.leagueInput.value, GUEST);
    assert.equal(loads.length, 1);
    assert.equal(app.homeLeagueId, HOME);
    assert.equal(app.isFplLinkAvailable(), false);
    assert.equal(app.fplLinkConfig.enabled, true);
  });

  test('a refusal is not read as settings: it would make every league the home one', async (t) => {
    const { world, loads } = await start(t, {
      fetch: { '/api/config': reply(429, { error: 'Too many requests, please try again later.' }) },
      storage: { fpl_league_id: GUEST }
    });
    assert.equal(loads.length, 0);
    assert.equal(world.$('#errorMessage').text, 'Too many requests, please try again later.');
  });

  test('a new device is asked for an id and is not told about the home league', async (t) => {
    const { world, app, loads } = await start(t, { fetch: { '/api/config': config } });
    assert.equal(loads.length, 0);
    const chooser = world.$('#leagueChooser');
    assert.match(chooser.text, /Enter your league ID/);
    assert.ok(!chooser.innerHTML.includes(HOME));
    chooser.querySelector('.chooser-load-btn').click();
    assert.equal(loads.length, 0);
    chooser.querySelector('input').value = ' 42 ';
    chooser.querySelector('input').fire('keydown', { key: 'Enter' });
    assert.equal(app.leagueInput.value, '42');
    assert.equal(loads.length, 1);
  });
});
