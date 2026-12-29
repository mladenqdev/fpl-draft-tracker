import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, test } from 'node:test';
import { ANA, BORIS, CECA } from './helpers/app-fixtures.mjs';
import { deferred, loadApp, plain, reply, settle, squash } from './helpers/app.mjs';

const LEGACY = JSON.parse(readFileSync(new URL('../static/legacy/2025-26.json', import.meta.url), 'utf8'));

/** Parses markup returned as a string */
function parse(world, html) {
  const host = world.document.createElement('div');
  host.innerHTML = html;
  return host;
}
/** A <tr> outside a table is fine for this small DOM */
const cells = (row) => row.elements.map((cell) => cell.text);

describe('every tab that loads by itself', () => {
  const TABS = {
    loadBenchData: ['/api/league/1/bench', '#benchStatsContainer', 'Failed to load bench statistics'],
    loadDraftData: ['/api/league/1/draft', '#draftContainer', 'Failed to load draft recap'],
    loadTransfersData: ['/api/league/1/transactions', '#transfersContainer', 'Failed to load transfer history'],
    loadTeamPredictionsData: ['/api/league/1/predictions', '#predictionsContainer', 'Failed to load predictions'],
    loadInFormData: ['/api/players/in-form?gws=5&top=10', '#inFormContainer', 'Failed to load in-form players'],
    loadFixturesData: ['/api/fixtures/difficulty?gws=3', '#fixturesContainer', 'Failed to load fixtures'],
    loadPlayerData: ['/api/players/data?league_id=1', '#playerDataResults', 'Failed to load player data'],
    loadRaceData: ['/api/league/1/story', '#raceCard .race-body', 'Failed to load season race']
  };

  for (const [loader, [url, container, message]] of Object.entries(TABS)) {
    test(`${loader}: spinner, then the data; once it is there it is not asked for again`, async (t) => {
      const answer = deferred();
      const world = loadApp(t, { fetch: { [url]: () => answer.promise } });
      const app = world.app({ leagueId: '1' });
      const loading = app[loader]();
      assert.ok(world.$(`${container} .spinner-small`));
      answer.resolve({});
      await loading;
      assert.equal(world.$(`${container} .spinner-small`), null);
      assert.match(world.$(container).text, /^No /);
      await app[loader]();
      assert.equal(world.requests.length, 1);
    });

    test(`${loader}: a failure is shown and the next visit tries again`, async (t) => {
      const world = loadApp(t, { fetch: { [url]: reply(503, {}) } });
      const app = world.app({ leagueId: '1' });
      await app[loader]();
      assert.ok(world.$(`${container} .error-state`).text.startsWith(message));
      await app[loader]();
      assert.equal(world.requests.length, 2);
    });

    for (const [what, answer, reason] of [
      ['a refusal', reply(500, { error: 'Could not load every gameweek.' }), 'Could not load every gameweek.'],
      ['an error body with status 200', reply(200, { error: 'Too many requests' }), 'Too many requests'],
      ['an error of the hosting platform', reply(504, { error: { code: '504', message: 'x' } }), null],
      ['a page instead of data', reply(502, '<html>'), null],
      ['nothing', reply(200, null), null]
    ]) {
      test(`${loader}: ${what} is an error to read and to try again, not data`, async (t) => {
        const answers = [answer, answer, {}];
        const world = loadApp(t, { fetch: { [url]: () => answers.shift() } });
        const app = world.app({ leagueId: '1' });
        await app[loader]();
        const text = `${message}${reason ? `: ${reason}` : ''} Try again`;
        assert.equal(world.$(container).text, text);
        world.$(`${container} button`).click();
        assert.ok(world.$(`${container} .spinner-small`));
        await settle();
        assert.equal(world.$(container).text, text);
        world.$(`${container} button`).click();
        await settle();
        assert.equal(world.$(`${container} .load-error`), null);
        assert.equal(world.requests.length, 3);
      });
    }

    test(`${loader}: an answer that cannot be drawn can be tried again as well`, async (t) => {
      const world = loadApp(t, { fetch: { [url]: {} } });
      const app = world.app({ leagueId: '1' });
      const render = { loadBenchData: 'renderBenchStats', loadDraftData: 'renderDraftRecap', loadTransfersData: 'renderTransfers',
        loadTeamPredictionsData: 'renderPredictions', loadInFormData: 'renderInFormPlayers', loadFixturesData: 'renderFixtures',
        loadPlayerData: 'renderPlayerData', loadRaceData: 'renderRace' }[loader];
      app[render] = () => assert.fail('unexpected shape');
      await app[loader]();
      delete app[render];
      world.$(`${container} button`).click();
      await settle();
      assert.equal(world.requests.length, 2);
      assert.equal(world.$(`${container} .load-error`), null);
    });
  }

  for (const [loader, url, answer] of [
    ['loadInFormData', TABS.loadInFormData[0], { gw_range: [18], players: [] }],
    ['loadFixturesData', TABS.loadFixturesData[0], { upcoming_gws: [19], teams: [] }]
  ]) {
    test(`${loader}: needs no league, so a switch meanwhile does not drop the answer`, async (t) => {
      const slow = deferred();
      const world = loadApp(t, { fetch: { [url]: () => slow.promise } });
      const app = world.app({ leagueId: '1' });
      const loading = app[loader]();
      app.enterLeague('2');
      slow.resolve(answer);
      await loading;
      assert.ok(world.$('.inform-table') ?? world.$('.fixtures-table'));
    });
  }
});

describe('the draft recap', () => {
  const recap = (t, changes = {}) => {
    const world = loadApp(t);
    return parse(world, world.app().buildDraftRecapHtml({ ...LEGACY.draft, ...changes }));
  };

  test('names the steal, the bust and the best draft', (t) => {
    const cards = recap(t).querySelectorAll('.draft-summary-card').map((c) => c.text);
    const [steal, bust] = [LEGACY.draft.steals[0], LEGACY.draft.busts[0]];
    const best = [...LEGACY.draft.managers].sort((a, b) => b.total_drafted_points - a.total_drafted_points)[0];
    assert.equal(cards.length, 3);
    assert.ok(cards[0].includes(`${steal.name} Pick #${steal.pick} → finished #${steal.points_rank}`));
    assert.ok(cards[1].includes(`${bust.name} Pick #${bust.pick} → finished #${bust.points_rank} of 45 drafted`));
    assert.ok(cards[2].includes(`Best draft ${best.manager}`));
  });

  test('the board has every pick under the manager who made it', (t) => {
    const board = recap(t).querySelector('.draft-board');
    const { managers, rounds } = LEGACY.draft;
    assert.deepEqual(board.querySelectorAll('.draft-manager-name').map((n) => n.text), managers.map((m) => m.manager));
    const picks = board.querySelectorAll('.draft-cell').slice(managers.length).map((c) => c.getAttribute('title'));
    const expected = rounds.flatMap((r) => managers.map((m) => `Pick #${r.picks.find((p) => p.entry_id === m.entry_id).pick}`));
    assert.deepEqual(picks, expected);
  });

  test('marks automatic picks, steals and busts', (t) => {
    const pick = { ...LEGACY.draft.rounds[0].picks[0], was_auto: true, is_steal: true, is_bust: false, name: 'Someone' };
    const host = recap(t, { rounds: [{ round: 1, picks: [pick] }] });
    assert.equal(host.querySelector('.draft-pick-name').text, 'Someone 🤖 💎');
    // Managers without a pick in that round have an empty cell
    assert.equal(host.querySelectorAll('.draft-cell').length, 2 * LEGACY.draft.managers.length);
  });

  test('before gameweek 1 hides the points, which are still those of last season', (t) => {
    const host = recap(t, { current_gw: 0, steals: [], busts: [] });
    assert.match(host.text, /Points, steals and busts appear once GW1 has been played/);
    assert.equal(host.querySelector('.draft-pick-pts'), null);
    assert.equal(host.querySelectorAll('.draft-pick-name').length, 45);
  });

  test('until enough was played says when steals and busts unlock', (t) => {
    const host = recap(t, { current_gw: 3, hindsight_available: false, steals: [], busts: [] });
    assert.match(host.text, /Unlock after GW19/);
  });

  test('without rounds the tab says there is no draft', (t) => {
    const world = loadApp(t);
    world.app({ draftData: { rounds: [] } }).renderDraftRecap();
    assert.equal(world.$('#draftContainer').text, 'No draft data available');
  });
});

describe('transfers', () => {
  const player = (id, name) => ({ id, name, position: 'MID', team: 'ARS' });
  const move = (gw, entry_id, manager, extra = {}) => ({
    gw, entry_id, manager, kind: 'w', accepted: true, net_gain: 5, player_in: player(gw, `In${gw}`), player_out: player(100 + gw, `Out${gw}`), ...extra
  });
  const DATA = {
    managers: [
      { entry_id: ANA, manager: 'Ana One', total_moves: 9, accepted: 7, waiver_success_rate: 78, total_net_gain: 12 },
      { entry_id: BORIS, manager: 'Boris Two', total_moves: 2, accepted: 2, waiver_success_rate: null, total_net_gain: -4 }
    ],
    best_pickups: [{ manager: 'Ana One', net_gain: 30, start_gw: 2, end_gw: 8, player_in: { name: 'Saka' }, player_out: { name: 'Isak' } }],
    worst_drops: [{ manager: 'Boris Two', gw: 4, points_after_drop: 77, player_out: { name: 'Palmer' } }],
    feed: [
      move(2, ANA, 'Ana One'),
      move(5, BORIS, 'Boris Two', { kind: 'f', net_gain: -3 }),
      move(5, ANA, 'Ana One', { accepted: false, net_gain: null }),
      move(3, ANA, 'Ana One', { net_gain: null })
    ]
  };
  const show = (t, data = DATA) => {
    const world = loadApp(t);
    const app = world.app({ transfersData: data });
    app.renderTransfers();
    return { world, app, box: world.$('#transfersContainer') };
  };

  test('the summary has the best pickup, the worst drop and the most active manager', (t) => {
    const cards = show(t).box.querySelectorAll('.draft-summary-card').map((c) => c.text);
    assert.deepEqual(cards, [
      '💎 Best pickup Saka +30 pts vs Isak (GW2–8) — Ana One',
      '💀 Worst drop Palmer 77 pts after being dropped in GW4 — Boris Two',
      '🔄 Most active Ana One Ana: 9 · Boris: 2 moves'
    ]);
  });

  test('the table signs the net gain and has a dash without waivers', (t) => {
    const rows = show(t).box.querySelectorAll('.transfers-table tbody tr');
    assert.deepEqual(rows.map(cells), [['Ana One', '9', '7', '78%', '+12'], ['Boris Two', '2', '2', '—', '-4']]);
    assert.equal(rows[1].querySelector('.net-gain').classList.contains('negative'), true);
  });

  test('the feed is grouped by gameweek, newest first, with the outcome of each move', (t) => {
    const { box } = show(t);
    const groups = box.querySelectorAll('.transfer-gw-group').map((g) => [
      g.querySelector('.transfer-gw-header').text,
      g.querySelectorAll('.transfer-item-header').map((h) => h.text)
    ]);
    assert.deepEqual(groups, [
      ['Gameweek 5', ['Boris FA -3', 'Ana W Denied']],
      ['Gameweek 3', ['Ana W']],
      ['Gameweek 2', ['Ana W +5']]
    ]);
    assert.equal(box.querySelector('.transfer-in').text, '⬆ In5 MID · ARS');
    assert.equal(box.querySelector('.transfer-out').dataset.cardRef, 'id:105');
  });

  test('the chips filter the feed by manager', (t) => {
    const { app, box } = show(t);
    const count = () => box.querySelectorAll('.transfer-item').length;
    assert.equal(box.querySelector('.filter-chip.active').text, 'All');
    box.querySelector(`[data-manager-filter="${BORIS}"]`).click();
    assert.equal(count(), 1);
    assert.deepEqual(box.querySelectorAll('.filter-chip').filter((c) => c.classList.contains('active')).map((c) => c.text), ['Boris']);
    box.querySelector('[data-manager-filter="all"]').click();
    assert.equal(count(), 4);
    app.transfersManagerFilter = CECA;
    assert.match(app.renderTransfersFeed(), /No transfers for this manager/);
  });

  test('before the first transfer the tab says so', (t) => {
    assert.equal(show(t, { feed: [] }).box.text, 'No transfers made in this league yet');
  });
});

describe('season records', () => {
  const records = (t, r) => {
    const world = loadApp(t);
    return parse(world, world.app().renderRaceRecords({ records: r }));
  };

  test('last season shows all six', (t) => {
    const r = LEGACY.story.records;
    const cards = records(t, r).querySelectorAll('.record-card').map((c) => c.elements.slice(1).map((e) => e.text));
    const first = (w) => w.manager.split(' ')[0];
    assert.deepEqual(cards, [
      [`${r.highest_gw.points} pts`, `${r.highest_gw.manager} · GW${r.highest_gw.gw}`],
      [`${r.lowest_gw.points} pts`, `${r.lowest_gw.manager} · GW${r.lowest_gw.gw}`],
      [
        `${first(r.weeks_at_top[0])}: ${r.weeks_at_top[0].count}`,
        r.weeks_at_top.map((w) => `${first(w)}: ${w.count}`).join(' · ')
      ],
      [`${r.longest_streak.length} in a row`, `${r.longest_streak.manager} · GW${r.longest_streak.start_gw}–${r.longest_streak.end_gw}`],
      [`${r.biggest_lead.gap} pts`, `${r.biggest_lead.manager} · GW${r.biggest_lead.gw}`],
      [`${r.best_month.points} pts`, `${r.best_month.manager} · ${r.best_month.month_name}`]
    ]);
  });

  test('only known records are shown, and none is an empty text', (t) => {
    const world = loadApp(t);
    const app = world.app();
    assert.equal(app.renderRaceRecords({}), '');
    assert.equal(app.renderRaceRecords({ records: { weeks_at_top: [] } }), '');
    assert.equal(records(t, { biggest_lead: { gap: 9, manager: 'Ana One', gw: 3 } }).querySelectorAll('.record-card').length, 1);
  });
});

describe('bench points', () => {
  const entry = (extra = {}) => ({
    rank: 1, entry_id: ANA, entry_name: 'Alpha', player_name: 'Ana One', total_bench_points: 88, avg_bench_points: 4.9,
    worst_gw: 7, worst_gw_points: 21, gameweeks: [{ gw: 1, bench_points: 4 }, { gw: 2, bench_points: 5 }, { gw: 3, bench_points: 10 }], ...extra
  });

  test('a row has the total, the average and the worst gameweek, and opens the breakdown', (t) => {
    const world = loadApp(t);
    world.app({ benchData: { current_gw: 18, entries: [entry()] } }).renderBenchStats();
    const row = world.$('.bench-row');
    assert.deepEqual(cells(row), ['1', 'Alpha', 'Ana One', '88', '4.9', '21GW7']);
    assert.deepEqual(world.$$('.gw-chip').map((c) => c.classList.names[1]), [undefined, 'med-bench', 'high-bench']);
    const details = world.$(`#details-${ANA}`);
    row.click();
    assert.equal(details.classList.contains('hidden'), false);
    row.click();
    assert.equal(details.classList.contains('hidden'), true);
  });

  test('without a worst gameweek there is a dash', (t) => {
    const world = loadApp(t);
    assert.equal(parse(world, world.app().renderBenchRow(entry({ worst_gw: null }))).querySelector('.bench-worst').text, '-');
  });

  test('before gameweek 1 there is a text instead of zeros', (t) => {
    const world = loadApp(t);
    world.app({ benchData: { current_gw: 0, entries: [entry()] } }).renderBenchStats();
    assert.equal(world.$('#benchStatsContainer').text, 'No bench points until GW1 has been played');
  });
});

describe('team predictions', () => {
  const player = (id, extra) => ({ id, name: `P${id}`, team: 'ARS', position: 'DEF', ep_next: 2, chance_of_playing: null, news: '', ...extra });
  const entry = (extra) => ({
    rank: 2, entry_id: ANA, entry_name: 'Alpha', player_name: 'Ana One', predicted_points: 51.3, bench_points: 9.1,
    starting_xi: [player(1, { ep_next: 6 }), player(2, { ep_next: 4 }), player(3)], bench: [player(4)], flagged_bench: [], ...extra
  });

  test('a row has the figures and opens the squad', (t) => {
    const world = loadApp(t);
    world.app({ predictionsData: { next_gw: 19, current_gw: 18, entries: [entry()] } }).renderPredictions();
    assert.equal(world.$('.predictions-info').text, 'Predicted points for GW 19 (based on GW 18 lineup)');
    assert.deepEqual(cells(world.$('.prediction-row')), ['2', 'Alpha', 'Ana One', '51.3', '9.1', '-']);
    const details = world.$(`#pred-details-${ANA}`);
    assert.deepEqual(details.querySelectorAll('h4').map((h) => h.text), ['Starting XI', 'Bench']);
    assert.deepEqual(details.querySelectorAll('.player-chip').map((c) => c.classList.names[2]), ['ep-high', 'ep-med', undefined, undefined]);
    world.$('.prediction-row').click();
    assert.equal(details.classList.contains('hidden'), false);
  });

  test('good players left on the bench are flagged', (t) => {
    const world = loadApp(t);
    const host = parse(world, world.app().renderPredictionRow(entry({ flagged_bench: [player(4, { chance_of_playing: 50 })] })));
    assert.equal(host.querySelector('.flag-badge').text, '1 🔥');
    assert.ok(host.querySelector('.chip-highlighted .injury-flag'));
  });
});

describe('players in form', () => {
  const players = [{
    rank: 1, player_id: 5, name: 'Saka', position: 'MID', team: 'ARS', total_points: 26,
    gameweeks: [{ gw: 16, points: 12 }, { gw: 17, points: 5 }, { gw: 18, points: 1 }]
  }];

  test('have a cell per gameweek, coloured by points, and open the card', (t) => {
    const world = loadApp(t);
    world.app({ inFormData: { gw_range: [15, 16, 17, 18], players } }).renderInFormPlayers();
    assert.equal(world.$('.inform-info').text, 'Based on GW 15 - GW 18');
    const row = world.$('.inform-table tbody tr');
    assert.deepEqual(cells(row), ['1', 'Saka MID', 'ARS', '0', '12', '5', '1', '26']);
    assert.deepEqual(row.querySelectorAll('.gw-pts').map((c) => c.classList.names[1]), ['pts-low', 'pts-high', 'pts-med', 'pts-low']);
    assert.equal(row.dataset.cardRef, 'id:5');
  });

  test('before gameweek 1 the text makes sense', (t) => {
    const world = loadApp(t);
    world.app({ inFormData: { gw_range: [], players: [] } }).renderInFormPlayers();
    assert.equal(world.$('#inFormContainer').text, 'No form until GW1 has been played');
  });
});

describe('fixture difficulty', () => {
  test('a row has the opponents, home or away, and a dash for a blank gameweek', (t) => {
    const world = loadApp(t);
    const team = (rank) => ({
      rank, team_name: 'Arsenal', avg_difficulty: 2.6,
      fixtures: [{ gw: 19, opponent: 'CHE', is_home: true, difficulty: 5 }, { gw: 21, opponent: 'HUL', is_home: false, difficulty: 2 }]
    });
    world.app({ fixturesData: { upcoming_gws: [19, 20, 21], teams: [team(5), team(10), team(16)] } }).renderFixtures();
    const rows = world.$$('.fixtures-table tbody tr');
    assert.deepEqual(cells(rows[0]), ['5', 'Arsenal', 'CHE (H)', '-', 'HUL (A)', '2.6']);
    assert.deepEqual(rows.map((r) => r.classList.names[0]), ['easy-fixtures', undefined, 'hard-fixtures']);
    assert.ok(rows[0].querySelector('.avg-cell').classList.contains('fdr-medium'));
    assert.equal(world.$('.fixtures-info').text, 'Showing GW 19 - GW 21');
  });
});

test('after the last gameweek Fixtures has a text', (t) => {
  const world = loadApp(t);
  world.app({ fixturesData: { upcoming_gws: [], teams: [] } }).renderFixtures();
  assert.equal(world.$('#fixturesContainer').text, 'No gameweeks left this season');
});

describe('the Games tab', () => {
  const fixture = (id, extra) => ({
    id, home_team_short: 'ARS', away_team_short: 'CHE', kickoff_time: '2026-12-26T15:00:00Z', started: false,
    finished: false, finished_provisional: false, home_score: null, away_score: null, ...extra
  });
  const games = (gw, extra = {}) => ({
    selected_gw: gw, current_gw: 18, deadlines: { gw, gw_deadline: '2026-12-30T11:30:00Z', waivers_deadline: '2026-12-29T11:30:00Z' },
    schedule: [{ date: '2026-12-26', fixtures: [
      fixture(1), fixture(2, { started: true }), fixture(3, { started: true, home_score: 2, away_score: 1 }),
      fixture(4, { started: true, finished_provisional: true, home_score: 0, away_score: 3 }), fixture(5, { kickoff_time: null })
    ] }, { date: 'TBD', fixtures: [] }], ...extra
  });
  const open = async (t, fetch, now) => {
    const world = loadApp(t, { fetch, now });
    const app = world.app();
    await app.loadGamesData();
    return { world, app };
  };

  test('shows the kickoff time before a match and the score from the start on', async (t) => {
    const { world } = await open(t, { '/api/games': games(18) });
    assert.deepEqual(world.$$('.games-date-header').map((h) => h.text), ['Saturday, December 26, 2026', 'Date TBD']);
    assert.deepEqual(world.$$('.game-row').map((r) => r.text), ['ARS 15:00 CHE', 'ARS 0 0 CHE', 'ARS 2 1 CHE', 'ARS 0 3 CHE', 'ARS TBD CHE']);
    const states = world.$$('.game-row').map((r) => ['live', 'finished', 'clickable'].filter((c) => r.classList.contains(c)).join(' '));
    assert.deepEqual(states, ['', 'live clickable', 'live clickable', 'finished clickable', '']);
  });

  test('moves between gameweeks and stops at 1 and 38', async (t) => {
    const { world, app } = await open(t, { '/api/games': games(1), '/api/games/2': games(2) });
    assert.deepEqual([world.$('#prevGw').disabled, world.$('#nextGw').disabled], [true, false]);
    app.changeGw(-1);
    assert.equal(world.requests.length, 1);
    app.changeGw(1);
    await settle();
    assert.equal(world.$('#gamesGw').text, '2');
    app.selectedGw = 38;
    app.changeGw(1);
    app.renderGames();
    assert.equal(world.$('#nextGw').disabled, true);
    assert.equal(world.requests.length, 2);
  });

  test('keeps other gameweeks but asks for the current one again', async (t) => {
    const { world, app } = await open(t, { '/api/games': games(18), '/api/games/18': games(18), '/api/games/19': games(19) });
    for (const gw of [19, 18, 19, 18]) await app.loadGamesData(gw);
    assert.deepEqual(world.requests.map((r) => r.url), ['/api/games', '/api/games/19', '/api/games/18', '/api/games/18']);
  });

  test('a slow gameweek does not replace one that was already kept', async (t) => {
    const slow = deferred();
    const { world, app } = await open(t, { '/api/games': games(18), '/api/games/17': games(17), '/api/games/19': () => slow.promise });
    await app.loadGamesData(17);
    app.loadGamesData(19);
    app.loadGamesData(17);
    slow.resolve(reply(500, {}));
    await settle();
    assert.equal(world.$('#gamesGw').text, '17');
    assert.equal(world.$('#gamesContainer .load-error'), null);
  });

  test('a gameweek that failed can be tried again, and that one is asked for', async (t) => {
    const answers = [reply(200, { error: 'FPL is updating' }), games(19)];
    const { world, app } = await open(t, { '/api/games': games(18), '/api/games/19': () => answers.shift() });
    await app.loadGamesData(19);
    assert.equal(world.$('#gamesContainer').text, 'Failed to load fixtures: FPL is updating Try again');
    world.$('#gamesContainer button').click();
    await settle();
    assert.equal(world.$('#gamesGw').text, '19');
  });

  test('a slow gameweek does not replace the one asked for after it', async (t) => {
    const slow = deferred();
    const { world, app } = await open(t, { '/api/games': games(18), '/api/games/19': () => slow.promise, '/api/games/17': games(17) });
    app.changeGw(1);
    app.changeGw(-1);
    await settle();
    slow.resolve(games(19));
    await settle();
    assert.equal(world.$('#gamesGw').text, '17');
  });

  test('a failure is shown', async (t) => {
    const { world } = await open(t, { '/api/games': reply(500, {}) });
    assert.match(world.$('#gamesContainer').text, /Failed to load fixtures/);
  });

  test('deadlines count down and turn urgent in the last two hours', (t) => {
    const at = (now, deadline) => {
      const world = loadApp(t, { now });
      world.app({ gamesData: { deadlines: { gw: 19, gw_deadline: deadline, waivers_deadline: null } } }).renderDeadlines();
      const item = world.$('.deadline-item');
      return [item.querySelector('.deadline-remaining').text, item.querySelector('.deadline-time').classList.names[1]];
    };
    const deadline = '2026-12-30T11:30:00Z';
    assert.deepEqual(at('2026-12-28T09:10:00Z', deadline), ['2d 2h', 'upcoming']);
    assert.deepEqual(at('2026-12-30T08:10:00Z', deadline), ['3h 20m', 'upcoming']);
    assert.deepEqual(at('2026-12-30T09:30:01Z', deadline), ['1h 59m', 'urgent']);
    assert.deepEqual(at('2026-12-30T11:00:00Z', deadline), ['30m', 'urgent']);
    assert.deepEqual(at('2026-12-30T11:30:01Z', deadline), ['Passed', 'passed']);
    assert.deepEqual(at('2026-12-30T11:00:00Z', null), ['TBD', 'passed']);
  });

  test('the deadline row names the gameweek and hides without data', (t) => {
    const world = loadApp(t);
    const app = world.app({ gamesData: games(19) });
    app.renderDeadlines();
    assert.equal(squash(world.$('.deadline-item').text), 'GW19 Deadline Wed, Dec 30, 11:30 AM 2d 1h');
    app.gamesData = {};
    app.renderDeadlines();
    assert.equal(world.$('#deadlinesContainer').classList.contains('hidden'), true);
  });

  const STATS = {
    started: true, finished_provisional: true, home_score: 3, away_score: 1,
    stats: {
      goals_scored: { home: [{ player_name: 'Saka', value: 2 }, { player_name: 'Rice', value: 1 }], away: [{ player_name: 'Palmer', value: 1 }] },
      saves: { home: [], away: [{ player_name: 'Sanchez', value: 4 }] },
      bps: { home: Array.from({ length: 9 }, (_, i) => ({ player_name: `B${i}`, value: 40 - i })), away: [] },
      red_cards: { home: [], away: [] }
    }
  };

  test('a tap on a match opens its events, updates the score and a second tap closes them', async (t) => {
    const { world } = await open(t, { '/api/games': games(18), '/api/fixture/2/stats': STATS });
    const row = world.$('[data-fixture-id="2"]');
    row.click();
    assert.ok(world.$('#game-stats-2 .spinner'));
    await settle();
    assert.equal(row.querySelector('.score').text, '3 1');
    assert.equal(row.classList.contains('finished') && !row.classList.contains('live'), true);
    const sections = world.$$('#game-stats-2 .stat-section');
    assert.deepEqual(sections.map((s) => s.querySelector('.stat-header').text), ['Goals Scored', 'Saves', 'Bonus Points System']);
    assert.equal(sections[0].querySelector('.stat-home').innerHTML, 'Saka ×2<br>Rice');
    assert.equal(sections[1].querySelector('.stat-away').text, 'Sanchez (4)');
    assert.equal(sections[2].querySelector('.stat-home').innerHTML.split('<br>').length, 5);
    row.click();
    assert.equal(world.$('#game-stats-2').innerHTML, '');
    row.click();
    await settle();
    assert.equal(world.requests.length, 3);
  });

  test('events that cannot be loaded say so and leave the score alone', async (t) => {
    for (const answer of [reply(500, {}), reply(200, { error: 'Too many requests' })]) {
      const { world } = await open(t, { '/api/games': games(18), '/api/fixture/3/stats': answer });
      const row = world.$('[data-fixture-id="3"]');
      row.click();
      await settle();
      assert.equal(world.$('#game-stats-3').text, 'Failed to load stats');
      assert.equal(row.querySelector('.score').text, '2 1');
    }
  });
});

describe('Legacy', () => {
  const ready = (t, fetch) => {
    const world = loadApp(t, { fetch });
    const app = world.app();
    app.renderLegacy();
    return { world, app, box: world.$('#legacyContainer') };
  };

  test('every season has a podium of three, and its recap file exists', (t) => {
    const { LEGACY_SEASONS } = loadApp(t);
    for (const { season, podium, data } of plain(LEGACY_SEASONS)) {
      assert.deepEqual(podium.map((p) => p.rank), [1, 2, 3], season);
      if (data) JSON.parse(readFileSync(new URL(`..${data}`, import.meta.url), 'utf8'));
    }
  });

  test('lists the seasons, and only those with a recap can be opened', (t) => {
    const { world, box } = ready(t);
    const seasons = plain(world.LEGACY_SEASONS);
    const names = (selector) => box.querySelectorAll(selector).map((c) => c.querySelector('.legacy-season').text);
    assert.deepEqual(names('.legacy-card'), seasons.map((s) => s.season));
    assert.deepEqual(names('.legacy-card-clickable'), seasons.filter((s) => s.data).map((s) => s.season));
    const [first, second, third] = seasons[0].podium.map((p) => p.manager);
    assert.ok(box.querySelector('.legacy-card').text.includes(`🏆 ${first} Champion 🥈 ${second} 🥉 ${third}`));
  });

  test('a season opens with its race, records, draft and transfers, and closes again', async (t) => {
    const { world, app, box } = ready(t, { '/static/legacy/2025-26.json': LEGACY });
    box.querySelector('.legacy-card-clickable').click();
    await settle();
    assert.deepEqual(box.querySelectorAll('.card-header').map((h) => h.querySelector('h3').text), ['Season Race', 'Season Records', 'Draft Recap', 'Transfers']);
    assert.equal(app.raceCharts.size, 1);
    // The champion is highlighted, whatever team this device follows
    const [chart] = app.raceCharts;
    const champion = plain(world.LEGACY_SEASONS)[0].podium[0].manager.toLowerCase();
    const winner = LEGACY.story.series.find((s) => s.manager.toLowerCase() === champion);
    assert.equal(chart.highlightId, winner.entry_id);
    world.$('#legacyBackBtn').click();
    assert.equal(app.raceCharts.size, 0);
    assert.equal(box.querySelectorAll('.legacy-card').length, 2);
  });

  test('a recap that cannot be loaded says so and offers the way back', async (t) => {
    const { box } = ready(t, { '/static/legacy/2025-26.json': reply(404, {}) });
    box.querySelector('.legacy-card-clickable').click();
    await settle();
    assert.match(box.text, /Failed to load season recap: Snapshot not found ‹ All seasons/);
  });
});
