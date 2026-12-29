// What init() wires up when the page opens. Everywhere else in these tests
// init() is left out.
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { ANA, STANDINGS, liveTeam } from './helpers/app-fixtures.mjs';
import { loadApp, plain, reply, settle } from './helpers/app.mjs';

const LEAGUE = {
  '/api/config': { home_league_id: 390 },
  '/api/league/390/info': { name: 'Friends' },
  '/api/league/390/standings': STANDINGS,
  '/api/league/390/monthly': [],
  '/api/league/390/story': { series: [] },
  '/api/gameweek/current': { current_gameweek: 18 },
  [`/api/league/390/live/${ANA}`]: liveTeam()
};

/** The page after it has opened and everything it asked for has come */
async function opened(t, { storage = { fpl_league_id: '390' }, fetch = {}, navigator, ...options } = {}) {
  const world = loadApp(t, { storage, fetch: { ...LEAGUE, ...fetch }, navigator, ...options });
  const app = world.start();
  await settle();
  return { world, app };
}
const fire = (el, type, props) => el.fire(type, props);

describe('when the page opens', () => {
  test('the league used last is loaded, and Legacy is there without asking', async (t) => {
    const { world, app } = await opened(t);
    assert.equal(world.$('#leagueName').text, 'Friends');
    assert.equal(world.$$('#standingsBody tr').length, 3);
    assert.ok(world.$('.legacy-card'));
    assert.equal(app.leagueId, '390');
  });

  test('the address decides the tab before anything has loaded', async (t) => {
    const world = loadApp(t, { hash: '#games', fetch: LEAGUE });
    world.start();
    assert.equal(world.$('.tab.active').dataset.tab, 'games');
    await settle();
  });

  test('sub-tab rows that do not fit show that they can be scrolled', async (t) => {
    const { world } = await opened(t);
    const nav = world.$('.stats-sub-tabs');
    const { classList } = nav.parent;
    Object.assign(nav, { scrollWidth: 700, clientWidth: 400 });
    fire(nav, 'scroll');
    assert.deepEqual([classList.contains('scroll-left'), classList.contains('scroll-right')], [false, true]);
    nav.scrollLeft = 300;
    world.resizeObservers.forEach((observer) => observer.callback());
    assert.deepEqual([classList.contains('scroll-left'), classList.contains('scroll-right')], [true, false]);
  });
});

describe('the league field', () => {
  const typed = async (t) => {
    const made = await opened(t, { storage: {} });
    made.world.$('#leagueId').value = '390';
    return made;
  };

  test('loads on Enter, not on other keys', async (t) => {
    const { world, app } = await typed(t);
    fire(world.$('#leagueId'), 'keypress', { key: '0' });
    assert.equal(app.leagueId, null);
    fire(world.$('#leagueId'), 'keypress', { key: 'Enter' });
    assert.equal(app.leagueId, '390');
    await settle();
    assert.equal(world.$('#leagueName').text, 'Friends');
  });

  test('loads with the button', async (t) => {
    const { world, app } = await typed(t);
    world.$('#loadLeague').click();
    assert.equal(app.leagueId, '390');
    await settle();
  });
});

describe('the tabs', () => {
  test('every tab and sub-tab goes to its own switch', async (t) => {
    const { world, app } = await opened(t);
    const calls = world.spy(app, 'switchTab', 'switchStandingsSubTab', 'switchStatsSubTab', 'switchLiveSubTab');
    const expected = [];
    for (const [selector, method] of [
      ['.tab', 'switchTab'],
      ['.standings-sub-tabs .sub-tab', 'switchStandingsSubTab'],
      ['.stats-sub-tabs .sub-tab', 'switchStatsSubTab'],
      ['.live-sub-tabs .sub-tab', 'switchLiveSubTab']
    ]) {
      for (const tab of world.$$(selector)) {
        tab.click();
        expected.push([method, tab.dataset.tab ?? tab.dataset.subtab]);
      }
    }
    assert.equal(expected.length, 18);
    assert.deepEqual(plain(calls), expected);
  });

  test('the arrows on Games ask for the gameweek before and after', async (t) => {
    const { world, app } = await opened(t);
    const calls = world.spy(app, 'changeGw');
    world.$('#prevGw').click();
    world.$('#nextGw').click();
    assert.deepEqual(plain(calls), [['changeGw', -1], ['changeGw', 1]]);
  });

  test('back and forward follow the address', async (t) => {
    const { world, app } = await opened(t);
    world.spy(app, 'loadGamesData');
    world.window.location.hash = '#games';
    world.fireWindow('popstate');
    assert.equal(app.currentTab, 'games');
    world.window.location.hash = '';
    world.fireWindow('popstate');
    assert.equal(app.currentTab, 'standings');
  });
});

describe('Player Data', () => {
  const PLAYERS = {
    next_gw: 19, current_gw: 18, owned_player_ids: [2],
    players: [
      { id: 1, name: 'Saka', team: 'ARS', position: 'MID', ep_next: 7, minutes: 900, chance_of_playing: null },
      { id: 2, name: 'Raya', team: 'ARS', position: 'GK', ep_next: 5, minutes: 1600, chance_of_playing: null },
      { id: 3, name: 'Gvardiol', team: 'MCI', position: 'DEF', ep_next: 4, minutes: 1500, chance_of_playing: null }
    ]
  };
  const playerData = async (t) => {
    const made = await opened(t, { hash: '#stats/playerdata', fetch: { '/api/players/data?league_id=390': PLAYERS } });
    made.names = () => made.world.$$('.ep-player-name').map((n) => n.text);
    return made;
  };

  test('typing filters once, 200 ms after the last letter', async (t) => {
    const { world, app, names } = await playerData(t);
    let searches = 0;
    const search = app.handlePlayerSearch;
    app.handlePlayerSearch = (...args) => (searches++, search.apply(app, args));
    const field = world.$('#playerSearch');
    for (const value of ['g', 'gv', 'gva']) {
      field.value = value;
      fire(field, 'input');
      world.clock.tick(199);
    }
    assert.equal(searches, 0);
    assert.deepEqual(names(), ['Saka', 'Gvardiol']);
    world.clock.tick(1);
    assert.equal(searches, 1);
    assert.deepEqual(names(), ['Gvardiol']);
  });

  test('the tabs above the list switch between free and all players', async (t) => {
    const { world, names } = await playerData(t);
    world.$('#playerDataFilterAll').click();
    assert.deepEqual(names(), ['Saka', 'Raya', 'Gvardiol']);
    world.$('#playerDataFilterAvailable').click();
    assert.deepEqual(names(), ['Saka', 'Gvardiol']);
  });

  const tick = (world, wanted) => {
    for (const box of world.$$('.position-filter-checkbox')) {
      if (box.checked === wanted.includes(box.value)) continue;
      box.checked = !box.checked;
      fire(box, 'change');
    }
  };

  test('what is ticked and sorted in the filter window waits for Done', async (t) => {
    const { world, app, names } = await playerData(t);
    world.$('#filtersBtn span').click();
    assert.equal(world.$('#filtersModal').style.display, 'flex');
    tick(world, ['DEF']);
    world.$('#sortBySelect').value = 'minutes';
    fire(world.$('#sortBySelect'), 'change');
    app.renderPlayerData();
    assert.deepEqual(names(), ['Saka', 'Gvardiol']);
    app.applyFilters();
    assert.deepEqual(names(), ['Gvardiol']);
    assert.equal(world.$('#playerDataTitle').text, 'DEF by Minutes');
  });

  test('a tap next to the filter window closes it and forgets what was ticked', async (t) => {
    const { world, app, names } = await playerData(t);
    world.$('#filtersBtn').click();
    tick(world, []);
    world.$('#filtersModal .modal-body').click();
    assert.equal(world.$('#filtersModal').style.display, 'flex');
    world.$('#filtersModal').click();
    assert.equal(world.$('#filtersModal').style.display, 'none');
    app.renderPlayerData();
    assert.deepEqual(names(), ['Saka', 'Gvardiol']);
    world.$('#filtersBtn').click();
    assert.ok(world.$$('.position-filter-checkbox').every((box) => box.checked));
  });
});

describe('Live', () => {
  const live = (t, options = {}) => opened(t, { hash: '#live', storage: { fpl_league_id: '390', fpl_default_team: ANA }, ...options });
  const liveCalls = (world) => world.requests.filter((r) => r.url.includes('/live/')).length;
  const turn = (world, hidden) => {
    world.document.hidden = hidden;
    world.document.run({ type: 'visibilitychange' });
  };

  test('polling stops in the background, and coming back refreshes at once', async (t) => {
    const { world } = await live(t);
    assert.deepEqual(world.clock.pending(), [{ delay: 30_000, repeat: true }]);
    turn(world, true);
    assert.deepEqual(world.clock.pending(), []);
    world.clock.tick(10 * 60_000);
    assert.equal(liveCalls(world), 1);
    turn(world, false);
    assert.equal(liveCalls(world), 2);
    await settle();
    assert.deepEqual(world.clock.pending(), [{ delay: 30_000, repeat: true }]);
  });

  test('coming back to another tab refreshes nothing', async (t) => {
    const { world } = await opened(t);
    const before = world.requests.length;
    turn(world, true);
    turn(world, false);
    assert.equal(world.requests.length, before);
  });

  test('coming back to the Scout segment asks for the Scout team', async (t) => {
    const { world, app } = await opened(t);
    const calls = world.spy(app, 'loadScoutTeam');
    app.currentTab = 'live';
    turn(world, true);
    assert.equal(calls.length, 0);
    turn(world, false);
    assert.equal(calls.length, 1);
  });

  test('a tapped notification opens Live, whatever segment was open before', async (t) => {
    let listener;
    const serviceWorker = { getRegistrations: async () => [], addEventListener: (type, handler) => type === 'message' && (listener = handler) };
    const { world, app } = await opened(t, { navigator: { serviceWorker } });
    app.currentLiveSubTab = 'scout';
    listener({ data: { type: 'something-else' } });
    listener({});
    assert.equal(app.currentTab, 'standings');
    listener({ data: { type: 'open-live' } });
    assert.deepEqual([app.currentTab, app.currentLiveSubTab, world.window.location.hash], ['live', 'live', '#live']);
    await settle();
  });

  test('the info button opens the explanation, a tap elsewhere closes it', async (t) => {
    const { world } = await live(t);
    const { classList } = world.$('#liveInfoTooltip');
    world.$('#liveInfoBtn span').click();
    assert.equal(classList.contains('show'), true);
    world.$('#liveInfoTooltip').click();
    assert.equal(classList.contains('show'), true);
    world.$('#leagueName').click();
    assert.equal(classList.contains('show'), false);
  });
});

test('the player card, the FPL segments and the Scout team have their listeners', async (t) => {
  const { world, app } = await opened(t);
  assert.ok(world.$('#fplSection').listeners.some((l) => l.type === 'click'));
  assert.ok(world.$('#scoutTeamSection').listeners.some((l) => l.type === 'click'));
  assert.ok(world.$('#liveNotifyBtn').listeners.some((l) => l.type === 'click'));
  app.showPlayerModal('<p>card</p>');
  fire(world.$('body'), 'keydown', { key: 'Escape' });
  assert.equal(world.$('#playerModal').classList.contains('hidden'), true);
});

test('when the settings cannot be loaded nothing is asked for and nothing breaks', async (t) => {
  const { world } = await opened(t, { fetch: { '/api/config': reply(502, '<html>') } });
  assert.deepEqual(world.requests.map((r) => r.url), ['/api/config']);
  assert.equal(world.$('#loadingOverlay').classList.contains('hidden'), true);
});
