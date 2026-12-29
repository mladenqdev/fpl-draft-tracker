import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { STANDINGS } from './helpers/app-fixtures.mjs';
import { loadApp, plain } from './helpers/app.mjs';

const LOADERS = [
  'loadRaceData', 'loadGamesData', 'loadPlayerData', 'loadTeamPredictionsData', 'loadInFormData',
  'loadFixturesData', 'loadBenchData', 'loadDraftData', 'loadTransfersData', 'initLiveTab'
];

function navWorld(t, { hash = '', fields = {} } = {}) {
  const world = loadApp(t, { hash });
  const app = world.app({ leagueId: '1', ...fields });
  const loads = world.spy(app, ...LOADERS);
  return { world, app, loads: () => loads.map(([name]) => name) };
}

const subTabs = (world, nav) => world.$$(`${nav} .sub-tab`).map((tab) => tab.dataset.subtab);
const active = (world, selector) => world.$$(selector).filter((el) => el.classList.contains('active'));

describe('the lists of valid sub-tabs', () => {
  const lists = (world, name) =>
    [...world.FPLDraftApp.prototype.restoreTabFromUrl.toString().matchAll(new RegExp(`${name} = \\[([\\s\\S]*?)\\];`, 'g'))].map(
      ([, body]) => [...body.matchAll(/"(\w+)"/g)].map(([, tab]) => tab)
    );

  test('are written twice in the source and must match the page both times', (t) => {
    const { world } = navWorld(t);
    const standings = subTabs(world, '.standings-sub-tabs');
    const stats = subTabs(world, '#stats-tab');
    assert.deepEqual(lists(world, 'validStandingsSubTabs'), [standings, standings]);
    assert.deepEqual(lists(world, 'validStatsSubTabs'), [stats, stats]);
  });

  test('every sub-tab on the page has a panel to show', (t) => {
    const { world } = navWorld(t);
    for (const tab of [...subTabs(world, '.standings-sub-tabs'), ...subTabs(world, '#stats-tab')]) {
      assert.ok(world.$(`#${tab}-subtab`), tab);
    }
  });
});

describe('opening an address', () => {
  for (const visualOnly of [true, false]) {
    const when = visualOnly ? 'when the page starts' : 'with the back button';

    test(`${when}, every sub-tab of the page opens from its own address`, (t) => {
      const { world: page } = navWorld(t);
      const all = [
        ...subTabs(page, '.standings-sub-tabs').map((s) => ['standings', s]),
        ...subTabs(page, '#stats-tab').map((s) => ['stats', s])
      ];
      for (const [tab, subtab] of all) {
        const { world, app } = navWorld(t, { hash: `#${tab}/${subtab}`, fields: { currentTab: 'games' } });
        app.restoreTabFromUrl(visualOnly);
        assert.equal(app.currentTab, tab);
        assert.equal(tab === 'stats' ? app.currentStatsSubTab : app.currentStandingsSubTab, subtab);
        assert.deepEqual(active(world, '.tab').map((el) => el.dataset.tab), [tab]);
        assert.deepEqual(active(world, '.tab-content').map((el) => el.id), [`${tab}-tab`]);
        assert.deepEqual(active(world, `#${tab}-tab .sub-tab`).map((el) => el.dataset.subtab), [subtab]);
        assert.deepEqual(active(world, `#${tab}-tab .subtab-content`).map((el) => el.id), [`${subtab}-subtab`]);
        assert.deepEqual(world.urls, [], 'restoring must not add a history entry');
      }
    });

    test(`${when}, an unknown tab or sub-tab changes nothing it does not know`, (t) => {
      const unknown = navWorld(t, { hash: '#nonsense/season', fields: { currentTab: 'games' } });
      unknown.app.restoreTabFromUrl(visualOnly);
      assert.equal(unknown.app.currentTab, 'games');

      const { app } = navWorld(t, { hash: '#stats/nonsense', fields: { currentTab: 'games' } });
      app.restoreTabFromUrl(visualOnly);
      assert.deepEqual([app.currentTab, app.currentStatsSubTab], ['stats', 'playerdata']);
    });

    test(`${when}, an old link to the Race sub-tab opens Season`, (t) => {
      const { app } = navWorld(t, { hash: '#standings/race', fields: { currentTab: 'games', currentStandingsSubTab: 'monthly' } });
      app.restoreTabFromUrl(visualOnly);
      assert.equal(app.currentStandingsSubTab, 'season');
    });

    test(`${when}, a guest league cannot open Legacy`, (t) => {
      const { app } = navWorld(t, { hash: '#standings/legacy', fields: { currentTab: 'games', isHomeLeague: false } });
      app.restoreTabFromUrl(visualOnly);
      assert.equal(app.currentStandingsSubTab, 'season');
    });

    test(`${when}, the Live segments open from their addresses`, (t) => {
      for (const [hash, segment] of [['#live', 'live'], ['#live/pick', 'pick'], ['#live/waivers', 'waivers'], ['#live/scout', 'scout'], ['#live/zzz', 'live']]) {
        const { app } = navWorld(t, { hash, fields: { currentTab: 'games', currentLiveSubTab: 'waivers' } });
        app.restoreTabFromUrl(visualOnly);
        assert.deepEqual([app.currentTab, app.currentLiveSubTab], ['live', segment], hash);
      }
    });
  }

  test('going back to the plain address opens the season table, where the app starts', (t) => {
    const { world, app, loads } = navWorld(t, { fields: { currentTab: 'games', currentStandingsSubTab: 'monthly' } });
    app.restoreTabFromUrl();
    assert.deepEqual([app.currentTab, app.currentStandingsSubTab], ['standings', 'season']);
    assert.deepEqual(active(world, '.tab-content').map((el) => el.id), ['standings-tab']);
    assert.deepEqual([...new Set(loads())], ['loadRaceData']);
    assert.deepEqual(world.urls, []);
  });

  test('without a hash the page starts as it is', (t) => {
    const { app, loads } = navWorld(t);
    app.restoreTabFromUrl(true);
    assert.equal(app.currentTab, 'standings');
    assert.deepEqual(loads(), []);
  });

  test('when the page starts loads nothing: the league is not known yet', (t) => {
    const { app, loads } = navWorld(t, { hash: '#stats/bench' });
    app.setupUrlNavigation();
    assert.equal(app.currentStatsSubTab, 'bench');
    assert.deepEqual(loads(), []);
  });

  test('going back between Live segments does not restart the tab', (t) => {
    const { world, app, loads } = navWorld(t, { hash: '#live/scout', fields: { currentTab: 'live' } });
    const calls = world.spy(app, 'renderFplLink', 'loadFplView');
    app.restoreTabFromUrl();
    assert.equal(app.currentLiveSubTab, 'scout');
    assert.deepEqual(loads(), []);
    assert.deepEqual(calls.map(([name]) => name), ['renderFplLink', 'loadFplView']);
  });

  test('the browser back button closes an open player card and follows the address', (t) => {
    const { world, app } = navWorld(t);
    app.setupUrlNavigation();
    app.showPlayerModal('<p>card</p>');
    world.window.location.hash = '#games';
    world.fireWindow('popstate');
    assert.equal(world.$('#playerModal').classList.contains('hidden'), true);
    assert.equal(app.currentTab, 'games');
  });
});

describe('the address of what is on screen', () => {
  test('names the tab and its sub-tab, and leaves out the default Live segment', (t) => {
    const { world, app } = navWorld(t);
    const hashFor = (fields) => {
      Object.assign(app, fields).updateUrl();
      return world.urls.at(-1);
    };
    assert.deepEqual(hashFor({ currentTab: 'standings', currentStandingsSubTab: 'monthly' }), ['push', '#standings/monthly']);
    assert.deepEqual(hashFor({ currentTab: 'stats', currentStatsSubTab: 'bench' }), ['push', '#stats/bench']);
    assert.deepEqual(hashFor({ currentTab: 'games' }), ['push', '#games']);
    assert.deepEqual(hashFor({ currentTab: 'live', currentLiveSubTab: 'live' }), ['push', '#live']);
    assert.deepEqual(hashFor({ currentTab: 'live', currentLiveSubTab: 'scout' }), ['push', '#live/scout']);
  });

  test('leads back to the same place', (t) => {
    const { world, app } = navWorld(t);
    app.switchTab('stats');
    app.switchStatsSubTab('transfers');
    const again = navWorld(t, { hash: world.window.location.hash });
    again.app.restoreTabFromUrl(true);
    assert.deepEqual([again.app.currentTab, again.app.currentStatsSubTab], ['stats', 'transfers']);
  });
});

describe('what a tab loads', () => {
  test('every stats sub-tab loads its own data', (t) => {
    const expected = {
      playerdata: 'loadPlayerData',
      teamep: 'loadTeamPredictionsData',
      inform: 'loadInFormData',
      fixtures: 'loadFixturesData',
      bench: 'loadBenchData',
      draft: 'loadDraftData',
      transfers: 'loadTransfersData'
    };
    const { world: page } = navWorld(t);
    assert.deepEqual(Object.keys(expected), subTabs(page, '#stats-tab'));
    for (const [subtab, loader] of Object.entries(expected)) {
      const { app, loads } = navWorld(t);
      app.switchStatsSubTab(subtab);
      assert.deepEqual(loads(), [loader]);
    }
  });

  test('data that is already there is not loaded again', (t) => {
    const { app, loads } = navWorld(t, {
      fields: {
        predictionsDataLoaded: true, inFormDataLoaded: true, fixturesDataLoaded: true,
        benchDataLoaded: true, draftDataLoaded: true, transfersDataLoaded: true
      }
    });
    for (const subtab of ['teamep', 'inform', 'fixtures', 'bench', 'draft', 'transfers']) app.loadStatsSubTabData(subtab);
    assert.deepEqual(loads(), []);
  });

  test('without a league only what needs none is loaded', (t) => {
    const { app, loads } = navWorld(t, { fields: { leagueId: null } });
    for (const subtab of ['playerdata', 'teamep', 'inform', 'fixtures', 'bench', 'draft', 'transfers']) app.loadStatsSubTabData(subtab);
    app.switchTab('live');
    assert.deepEqual(loads(), ['loadPlayerData', 'loadInFormData', 'loadFixturesData']);
  });

  test('switching main tabs loads the one that opens', (t) => {
    const { app, loads } = navWorld(t);
    for (const tab of ['games', 'stats', 'live', 'standings']) app.switchTab(tab);
    assert.deepEqual(loads(), ['loadGamesData', 'loadPlayerData', 'initLiveTab', 'loadRaceData']);
  });

  test('the race is loaded for Season only', (t) => {
    const { app, loads } = navWorld(t);
    app.switchStandingsSubTab('monthly');
    app.switchTab('standings');
    assert.deepEqual(loads(), []);
    app.switchStandingsSubTab('season');
    assert.deepEqual(loads(), ['loadRaceData']);
  });

  test('after a league loads the open tab gets its data', (t) => {
    for (const [fields, loader] of [
      [{ currentTab: 'standings' }, 'loadRaceData'],
      [{ currentTab: 'games' }, 'loadGamesData'],
      [{ currentTab: 'stats', currentStatsSubTab: 'draft' }, 'loadDraftData'],
      [{ currentTab: 'live' }, 'initLiveTab']
    ]) {
      const { app, loads } = navWorld(t, { fields });
      app.loadCurrentTabData();
      assert.deepEqual(loads(), [loader]);
    }
  });

  test('leaving Live stops the polling', (t) => {
    const { world, app } = navWorld(t, {
      fields: { currentTab: 'live', liveEntryId: 101, liveData: { live_status: { has_fixtures_scheduled: true, live: true } } }
    });
    app.scheduleLivePolling();
    assert.equal(world.clock.pending().length, 1);
    app.switchTab('games');
    assert.deepEqual(world.clock.pending(), []);
  });
});

describe('the Live tab', () => {
  const live = (t, storage, fields = {}) => {
    const world = loadApp(t, { storage });
    const app = world.app({ leagueId: '1', standingsData: STANDINGS, ...fields });
    const calls = world.spy(app, 'loadLiveData', 'syncPushTeam', 'syncFplLink');
    app.initLiveTab();
    return { world, app, calls: calls.map(([name]) => name) };
  };

  test('opens the default team when it plays in this league', (t) => {
    const { world, app, calls } = live(t, { fpl_default_team: 102 });
    assert.equal(app.liveEntryId, 102);
    assert.deepEqual(calls, ['loadLiveData', 'syncPushTeam', 'syncFplLink']);
    assert.equal(world.$('option[value="102"]').getAttribute('selected'), '');
    assert.equal(world.$('#setDefaultTeam').getAttribute('title'), 'Remove as default');
  });

  test('ignores a default team of another league and asks', (t) => {
    const { world, app, calls } = live(t, { fpl_default_team: 999 });
    assert.equal(app.liveEntryId, null);
    assert.deepEqual(calls, ['syncFplLink']);
    assert.equal(world.$('#livePitchContainer').text, 'Select a team to view live points');
  });

  test('without a league asks for one', (t) => {
    const { world, calls } = live(t, {}, { standingsData: null });
    assert.deepEqual(calls, ['syncFplLink']);
    assert.equal(world.$('#liveContainer').text, 'Load a league first to view live updates');
  });

  test('choosing a team in the list loads it and forgets the points of the last one', (t) => {
    const { world, app } = live(t, {}, { lastLivePoints: { 1: 5 } });
    const calls = world.spy(app, 'loadLiveData');
    const select = world.$('#liveTeamSelect');
    select.value = '103';
    select.fire('change');
    assert.equal(app.liveEntryId, 103);
    assert.deepEqual(plain(app.lastLivePoints), {});
    assert.equal(calls.length, 1);
  });

  test('the star sets and clears the default team', (t) => {
    const { world } = live(t, {}, { liveEntryId: 103 });
    world.$('#setDefaultTeam').click();
    assert.equal(world.localStorage.getItem('fpl_default_team'), '103');
    assert.equal(world.$('.star-icon').text, '★');
    world.$('#setDefaultTeam').click();
    assert.equal(world.localStorage.getItem('fpl_default_team'), null);
    assert.equal(world.$('.star-icon').text, '☆');
  });
});
