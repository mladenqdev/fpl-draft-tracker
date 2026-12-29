import { ENTRY, GW, LEAGUE, STARTING, BENCH, createLiveWorld, idsOf, playerIn } from './helpers/server-live-world.mjs';
import { installClock } from './helpers/clock.mjs';
import { GAMEWEEKS, clubOf, clubsWithMatches, goldenGameweek, legacy, officialPoints, sweep } from './helpers/server-golden.mjs';
import { importServer } from './helpers/env.mjs';
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

const { LeagueDataProcessor } = await importServer('data-processor.js');

const subsOf = (view) => view.projected_subs.map((s) => [s.out_id, s.in_id]);

describe('lineup and totals', () => {
  test('the eleven starters count, the bench is kept apart', async () => {
    const world = createLiveWorld();
    world.play(21, 90, 12);
    world.play(33, 45, -1);
    world.play(25, 90, 7);
    const view = await world.view();
    assert.equal(view.total_points, 9 * 2 + 12 - 1);
    assert.equal(view.bench_points, 3 * 2 + 7);
    assert.deepEqual(idsOf(view.starting_xi), STARTING);
    assert.deepEqual(idsOf(view.bench), BENCH);
    assert.equal(view.formation, '3-4-3');
  });

  test('players are ordered by slot whatever order FPL sends them in', async () => {
    const world = createLiveWorld();
    world.picks.reverse();
    const view = await world.view();
    assert.deepEqual(idsOf(view.starting_xi), STARTING);
    assert.deepEqual(idsOf(view.bench), BENCH);
  });

  test('says whose team it is, for which gameweek and when', async (t) => {
    installClock(t, '2026-12-26T16:00:00Z');
    const view = await createLiveWorld().view();
    assert.equal(view.current_gw, GW);
    assert.equal(view.entry_id, ENTRY);
    assert.equal(view.entry_name, 'First FC');
    assert.equal(view.player_name, 'Test Manager');
    assert.match(view.timestamp, /^2026-12-26T16:00:0/);
  });

  test('asks FPL for this manager in the current gameweek', async () => {
    const world = createLiveWorld();
    await world.view();
    const called = (name) => world.calls.filter(([n]) => n === name);
    assert.deepEqual(called('getEntryEvent'), [['getEntryEvent', ENTRY, GW]]);
    assert.deepEqual(called('getLeagueDetails'), [['getLeagueDetails', LEAGUE]]);
    assert.deepEqual(called('getEventLive'), [['getEventLive', GW]]);
    assert.deepEqual(called('getFplEventLive'), [['getFplEventLive', GW]]);
  });

  test('a manager who is not in the league is shown as Unknown', async () => {
    const world = createLiveWorld();
    world.entries = [{ entry_id: 5, entry_name: 'Other' }];
    const view = await world.view();
    assert.equal(view.entry_name, 'Unknown');
    assert.equal(view.player_name, '');
    assert.equal(view.total_points, 22);
  });

  test('without a lineup the team is empty but the match status still works', async () => {
    const world = createLiveWorld({ state: 'live' });
    world.down.add('getEntryEvent');
    const view = await world.view();
    assert.equal(view.lineup_available, false);
    assert.deepEqual([view.starting_xi, view.bench, view.projected_subs], [[], [], []]);
    assert.deepEqual([view.total_points, view.bench_points], [0, 0]);
    assert.equal(view.live_status.live, true);
    assert.equal((await createLiveWorld().view()).lineup_available, true);
  });

  test('before the season starts there is nothing to show and nothing to reconcile', async () => {
    const world = createLiveWorld();
    world.gw = 0;
    world.down.add('getEntryEvent').add('getEventLive');
    const view = await world.view();
    assert.equal(view.current_gw, 0);
    assert.equal(view.lineup_available, false);
    assert.equal(view.live_status.has_fixtures_scheduled, false);
    assert.ok(!world.calls.some(([name]) => name === 'getFplEventLive'));
  });
});

describe('one player', () => {
  test('every match number lands in its own field', async () => {
    const world = createLiveWorld();
    world.play(21, 88, 15, {
      goals_scored: 2, assists: 3, clean_sheets: 1, bps: 44, yellow_cards: 5, red_cards: 6, saves: 7,
      own_goals: 8, penalties_saved: 9, penalties_missed: 10, goals_conceded: 11, starts: 1,
      expected_goals: '0.75', expected_assists: '0.25', expected_goal_involvements: '1.00',
      expected_goals_conceded: '1.50', defensive_contribution: 12, bonus: 1
    });
    const p = playerIn(await world.view(), 21);
    const expected = {
      id: 21, name: 'P21', full_name: 'F L21', code: 5021, team: 'C21', team_name: 'Club 21', team_id: 21,
      position: 'MID', element_type: 3, slot: 5, minutes: 88, raw_points: 15, goals: 2, assists: 3, clean_sheet: 1,
      bps: 44, yellow_cards: 5, red_cards: 6, saves: 7, own_goals: 8, penalties_saved: 9, penalties_missed: 10,
      goals_conceded: 11, started: 1, expected_goals: 0.75, expected_assists: 0.25, expected_goal_involvements: 1,
      expected_goals_conceded: 1.5, defensive_contribution: 12, bonus: 1, has_played: true
    };
    assert.deepEqual(Object.fromEntries(Object.keys(expected).map((key) => [key, p[key]])), expected);
  });

  test('without any stats he has zeros and has not played', async () => {
    const world = createLiveWorld({ state: 'upcoming' });
    delete world.draft[21];
    const p = playerIn(await world.view(), 21);
    for (const key of ['points', 'display_points', 'minutes', 'bonus', 'expected_goals', 'saves', 'started']) {
      assert.equal(p[key], 0, key);
    }
    assert.equal(p.has_played, false);
  });

  test('availability comes from FPL as it is, with "no flag" kept as null', async () => {
    const world = createLiveWorld();
    world.addPlayer(21, { chance_of_playing_next_round: 0, status: 'i', news: 'Knee injury' });
    world.addPlayer(22, { chance_of_playing_next_round: 75, status: 'd', news: 'Knock' });
    const view = await world.view();
    const flags = (id) => {
      const p = playerIn(view, id);
      return [p.chance_of_playing, p.status, p.news];
    };
    assert.deepEqual(flags(21), [0, 'i', 'Knee injury']);
    assert.deepEqual(flags(22), [75, 'd', 'Knock']);
    assert.deepEqual(flags(23), [null, 'a', '']);
  });

  test('shirt colour follows the club, grey for one we do not know', async () => {
    const world = createLiveWorld();
    world.teams[21].short_name = 'ARS';
    const view = await world.view();
    assert.equal(playerIn(view, 21).team_color, '#e30613');
    assert.equal(playerIn(view, 22).team_color, '#666666');
  });

  test('a player FPL has just added is still counted', async () => {
    const world = createLiveWorld();
    delete world.players[21];
    world.play(21, 90, 9);
    const view = await world.view();
    const p = playerIn(view, 21);
    assert.deepEqual([p.name, p.position, p.team, p.points], ['Player 21', '', '', 9]);
    assert.equal(view.total_points, 10 * 2 + 9);
  });
});

describe('the opponent', () => {
  const opponentOf = (view, id) => {
    const { opponent, opponent_name, is_home, opponent_label } = playerIn(view, id);
    return { opponent, opponent_name, is_home, opponent_label };
  };

  test('home and away', async () => {
    const world = createLiveWorld();
    world.removeMatch(21);
    world.removeMatch(22);
    world.addFixture(21, 22);
    const view = await world.view();
    assert.deepEqual(opponentOf(view, 21), {
      opponent: 'C22', opponent_name: 'Club 22', is_home: true, opponent_label: 'C22 (H)'
    });
    assert.deepEqual(opponentOf(view, 22), {
      opponent: 'C21', opponent_name: 'Club 21', is_home: false, opponent_label: 'C21 (A)'
    });
  });

  test('both matches of a double gameweek, earlier kickoff first', async () => {
    const world = createLiveWorld();
    world.removeMatch(21);
    world.addFixture(21, 22, 'upcoming', { kickoff_time: '2026-12-29T20:00:00Z' });
    world.addFixture(23, 21, 'played', { kickoff_time: '2026-12-26T12:30:00Z' });
    const view = await world.view();
    assert.equal(opponentOf(view, 21).opponent_label, 'C23 (A), C22 (H)');
    assert.equal(opponentOf(view, 21).opponent, 'C23');
  });

  test('none in a blank gameweek', async () => {
    const world = createLiveWorld();
    world.removeMatch(21);
    const view = await world.view();
    assert.deepEqual(opponentOf(view, 21), {
      opponent: null, opponent_name: null, is_home: null, opponent_label: null
    });
    assert.equal(playerIn(view, 21).fixture_started, false);
    assert.equal(playerIn(view, 21).fixture_finished, false);
  });

  test('a club missing from the team list', async () => {
    const view = await createLiveWorld().view();
    assert.equal(opponentOf(view, 21).opponent_label, '??? (H)');
    assert.equal(opponentOf(view, 21).opponent_name, 'Unknown');
  });
});

describe('match status', () => {
  const START = '2026-12-26T15:00:00Z';
  const LATER = '2026-12-26T17:30:00Z';

  for (const [name, matches, expected] of [
    ['before the first kickoff', ['upcoming', 'upcoming'], { live: false, all_finished: false, next_kickoff: START }],
    ['during a match', ['live', 'upcoming'], { live: true, all_finished: false, next_kickoff: LATER }],
    ['between two matches', ['played', 'upcoming'], { live: false, all_finished: false, next_kickoff: LATER }],
    ['last match running', ['played', 'live'], { live: true, all_finished: false, next_kickoff: null }],
    ['final whistle, bonus pending', ['final', 'played'], { live: false, all_finished: true, next_kickoff: null }],
    ['everything settled', ['final', 'final'], { live: false, all_finished: true, next_kickoff: null }]
  ]) {
    test(name, async () => {
      const world = createLiveWorld();
      world.fixtures = [];
      world.addFixture(21, 521, matches[1], { kickoff_time: LATER });
      world.addFixture(11, 511, matches[0], { kickoff_time: START });
      const { live_status } = await world.view();
      assert.deepEqual(live_status, { ...expected, has_fixtures_scheduled: true });
    });
  }

  test('other gameweeks do not count', async () => {
    const world = createLiveWorld({ state: 'final' });
    world.addFixture(21, 522, 'live', { event: GW - 1 });
    world.addFixture(21, 523, 'upcoming', { event: GW + 1 });
    const view = await world.view();
    assert.equal(view.live_status.live, false);
    assert.equal(view.live_status.all_finished, true);
    assert.equal(playerIn(view, 21).opponent_label, '??? (H)');
  });

  test('a player in a double gameweek has finished only after both matches', async () => {
    const world = createLiveWorld();
    world.addFixture(521, 21, 'upcoming');
    let p = playerIn(await world.view(), 21);
    assert.deepEqual([p.fixture_started, p.fixture_finished], [true, false]);
    world.fixtures.at(-1).started = true;
    world.fixtures.at(-1).finished_provisional = true;
    p = playerIn(await world.view(), 21);
    assert.deepEqual([p.fixture_started, p.fixture_finished], [true, true]);
  });
});

describe('when part of FPL does not answer', () => {
  const draftFixture = (fields) => ({
    id: 1, event: GW, team_h: 22, team_a: 21, started: true, finished: false, finished_provisional: false,
    kickoff_time: '2026-12-26T15:00:00Z', ...fields
  });

  test('fixtures come from the Draft live feed when the main game is down', async () => {
    const world = createLiveWorld();
    world.down.add('getFixtures');
    world.draftFixtures = [draftFixture(), draftFixture({ id: 2, event: GW + 1, team_h: 23 })];
    const view = await world.view();
    assert.equal(playerIn(view, 21).opponent_label, 'C22 (A)');
    assert.equal(playerIn(view, 23).opponent_label, null);
    assert.equal(view.live_status.live, true);
  });

  test('and when the main game lists none for this gameweek', async () => {
    const world = createLiveWorld();
    world.fixtures = [];
    world.draftFixtures = [draftFixture()];
    assert.equal(playerIn(await world.view(), 21).opponent_label, 'C22 (A)');
  });

  test('the main fixtures win while they are there', async () => {
    const world = createLiveWorld();
    world.draftFixtures = [draftFixture()];
    assert.equal(playerIn(await world.view(), 21).opponent_label, '??? (H)');
  });

  test('no fixtures from either: points stay, nothing is projected', async () => {
    const world = createLiveWorld();
    world.down.add('getFixtures');
    world.play(21, 0, 0);
    const view = await world.view();
    assert.equal(view.total_points, 20);
    assert.equal(view.live_status.has_fixtures_scheduled, false);
    assert.deepEqual(view.projected_subs, []);
  });

  test('points come from the main game when the Draft live feed is down', async () => {
    const world = createLiveWorld();
    world.down.add('getEventLive');
    world.main = Object.fromEntries(Object.entries(world.draft).map(([id, stats]) => [id, { ...stats, total_points: 3 }]));
    assert.equal((await world.view()).total_points, 33);
  });

  test('Draft points are used when the main live feed is down', async () => {
    const world = createLiveWorld();
    world.down.add('getFplEventLive');
    assert.equal((await world.view()).total_points, 22);
  });
});

describe('the fresher of the two live feeds', () => {
  test('a player frozen in the Draft feed takes everything from the main game', async () => {
    const world = createLiveWorld({ state: 'live' });
    world.play(21, 30, 2, { goals_scored: 0, bps: 5 });
    world.main[21] = { minutes: 75, total_points: 8, goals_scored: 1, bps: 0 };
    const view = await world.view();
    const p = playerIn(view, 21);
    assert.deepEqual([p.minutes, p.raw_points, p.goals, p.bps], [75, 8, 1, 0]);
  });

  test('with equal or fewer minutes the Draft feed stays the authority', async () => {
    const world = createLiveWorld({ state: 'live' });
    for (const id of [21, 22]) world.play(id, 60, 5);
    world.main[21] = { minutes: 60, total_points: 99 };
    world.main[22] = { minutes: 59, total_points: 99 };
    const view = await world.view();
    assert.equal(playerIn(view, 21).raw_points, 5);
    assert.equal(playerIn(view, 22).raw_points, 5);
  });

  test('two players a name and club cannot tell apart are left on Draft data', async () => {
    const world = createLiveWorld({ state: 'live' });
    world.addPlayer(26, { web_name: 'P21', team: 21 });
    world.main[21] = { minutes: 91, total_points: 50 };
    world.main[26] = { minutes: 91, total_points: 60 };
    assert.equal(playerIn(await world.view(), 21).raw_points, 2);
  });

  test('also when only the main game has the namesake', async () => {
    const world = createLiveWorld({ state: 'live' });
    world.main[21] = { minutes: 91, total_points: 50 };
    const { client } = world.processor;
    const original = client.getFplPlayersMap;
    client.getFplPlayersMap = async () => ({ ...(await original()), 1999: { web_name: 'P21', team: 21 } });
    assert.equal(playerIn(await world.view(), 21).raw_points, 2);
  });

  test('or only the Draft game', async () => {
    const world = createLiveWorld({ state: 'live' });
    world.addPlayer(26, { web_name: 'P21', team: 21 });
    world.main[26] = { minutes: 91, total_points: 60 };
    const { client } = world.processor;
    const original = client.getFplPlayersMap;
    client.getFplPlayersMap = async () => {
      const { 1021: missing, ...rest } = await original();
      return rest;
    };
    assert.equal(playerIn(await world.view(), 21).raw_points, 2);
  });

  test('the same name at another club is somebody else', async () => {
    const world = createLiveWorld({ state: 'live' });
    world.addPlayer(26, { web_name: 'P21' });
    world.main[21] = { minutes: 91, total_points: 6 };
    world.main[26] = { minutes: 91, total_points: 9 };
    assert.equal(playerIn(await world.view(), 21).raw_points, 6);
  });

  test('both shapes FPL uses for the player list are read', async () => {
    const world = createLiveWorld({ state: 'live' });
    const { client } = world.processor;
    client.getEventLive = async () => ({ elements: [{ id: 21, stats: { minutes: 10, total_points: 1 } }, { id: 22, stats: { minutes: 90, total_points: 4 } }] });
    client.getFplEventLive = async () => ({ elements: { 1021: { stats: { minutes: 80, total_points: 7 } }, 7777: { stats: { minutes: 90 } } } });
    const view = await world.view();
    assert.equal(playerIn(view, 21).raw_points, 7);
    assert.equal(playerIn(view, 22).raw_points, 4);
  });

  test('the cached Draft feed is not written to', async () => {
    const world = createLiveWorld({ state: 'live' });
    const cached = { elements: { 21: { stats: { minutes: 10, total_points: 1 } } } };
    world.processor.client.getEventLive = async () => cached;
    world.main[21] = { minutes: 80, total_points: 7 };
    await world.view();
    assert.deepEqual(cached, { elements: { 21: { stats: { minutes: 10, total_points: 1 } } } });
  });
});

describe('provisional bonus', () => {
  const HOME = 71;
  const AWAY = 72;
  // The players in `bps` meet in one match, MIDs at home and FWDs away
  function oneMatch(state, bps, fields = {}) {
    const world = createLiveWorld();
    for (const [id, value] of Object.entries(bps)) {
      world.players[id].team = id < 30 ? HOME : AWAY;
      world.play(id, 90, 2, { bps: value, bonus: 0, ...fields[id] });
    }
    world.addFixture(HOME, AWAY, state);
    return world;
  }
  const bonusOf = (view) =>
    Object.fromEntries(view.starting_xi.filter((p) => p.bonus > 0).map((p) => [p.id, p.bonus]));

  for (const [name, bps, expected] of [
    ['3, 2 and 1 for the best three of both teams', { 21: 40, 22: 10, 23: 30, 31: 35, 32: 20 }, { 21: 3, 31: 2, 23: 1 }],
    ['two level at the top get 3 each, the next one 1', { 21: 40, 31: 40, 22: 30, 23: 20 }, { 21: 3, 31: 3, 22: 1 }],
    ['three level at the top get 3 each and nobody else any', { 21: 40, 31: 40, 22: 40, 23: 30 }, { 21: 3, 31: 3, 22: 3 }],
    ['two level in second get 2 each, no 1 is given', { 21: 40, 31: 30, 22: 30, 23: 20 }, { 21: 3, 31: 2, 22: 2 }],
    ['level in third all get 1', { 21: 40, 31: 30, 22: 20, 23: 20, 24: 10 }, { 21: 3, 31: 2, 22: 1, 23: 1 }]
  ]) {
    test(name, async () => {
      assert.deepEqual(bonusOf(await oneMatch('live', bps).view()), expected);
    });
  }

  test('is added to the points but shown apart from them', async () => {
    const view = await oneMatch('live', { 21: 40, 22: 30, 23: 20 }).view();
    const p = playerIn(view, 21);
    assert.deepEqual([p.points, p.display_points, p.bonus, p.bonus_provisional], [5, 2, 3, true]);
    assert.equal(view.total_points, 22 + 6);
  });

  test('confirmed bonus is already inside the FPL points and is not added twice', async () => {
    const world = oneMatch('final', { 21: 40, 22: 30, 23: 20, 31: 10 }, {
      21: { bonus: 3, total_points: 5 }, 22: { bonus: 2, total_points: 4 }, 23: { bonus: 1, total_points: 3 }
    });
    const view = await world.view();
    const p = playerIn(view, 21);
    assert.deepEqual([p.points, p.display_points, p.bonus, p.bonus_provisional], [5, 2, 3, false]);
    assert.equal(view.total_points, 22 + 6);
  });

  test('once FPL confirms a match nobody in it gets provisional bonus', async () => {
    const world = oneMatch('final', { 21: 40, 22: 50, 23: 20 }, { 21: { bonus: 3, total_points: 5 } });
    assert.deepEqual(bonusOf(await world.view()), { 21: 3 });
  });

  test('it stays until FPL confirms, after the final whistle too', async () => {
    assert.deepEqual(bonusOf(await oneMatch('played', { 21: 40, 22: 30, 23: 20 }).view()), { 21: 3, 22: 2, 23: 1 });
  });

  test('nobody gets any before kickoff, and an unused player never does', async () => {
    assert.deepEqual(bonusOf(await oneMatch('upcoming', { 21: 40 }).view()), {});
    const world = oneMatch('live', { 21: 40, 22: 30, 23: 0 });
    world.play(23, 0, 0, { bps: 99 });
    assert.deepEqual(bonusOf(await world.view()), { 21: 3, 22: 2 });
  });

  test('each match has its own three', async () => {
    const world = oneMatch('live', { 21: 40, 31: 10 });
    world.players[11].team = 73;
    world.players[12].team = 73;
    world.addFixture(73, 74, 'live');
    world.play(11, 90, 2, { bps: 12 });
    world.play(12, 90, 2, { bps: 9 });
    assert.deepEqual(bonusOf(await world.view()), { 21: 3, 31: 2, 11: 3, 12: 2 });
  });

  test('counts players of other managers and of nobody', async () => {
    const world = oneMatch('live', { 21: 40, 22: 30 });
    world.addPlayer(29, { team: AWAY });
    world.play(29, 90, 2, { bps: 50 });
    assert.deepEqual(bonusOf(await world.view()), { 21: 2, 22: 1 });
  });

  test('uses the merged feed, so a frozen player is ranked by his real BPS', async () => {
    const world = oneMatch('live', { 21: 5, 22: 30, 23: 20, 24: 10 });
    world.play(21, 20, 1, { bps: 5 });
    world.main[21] = { minutes: 90, total_points: 7, bps: 60 };
    assert.deepEqual(bonusOf(await world.view()), { 21: 3, 22: 2, 23: 1 });
  });

  test('a multiplier applies to provisional bonus too', async () => {
    const world = oneMatch('live', { 21: 40 });
    world.picks.find((p) => p.element === 21).multiplier = 2;
    const p = playerIn(await world.view(), 21);
    assert.deepEqual([p.points, p.display_points], [10, 4]);
  });

  test('in a double gameweek it works while one match has started', async () => {
    const world = oneMatch('live', { 21: 40, 31: 30 });
    world.addFixture(HOME, 75, 'upcoming');
    assert.deepEqual(bonusOf(await world.view()), { 21: 3, 31: 2 });
  });

  test('and stops for a club once its second match starts, BPS covers both by then', async () => {
    const world = oneMatch('played', { 21: 40, 22: 30 });
    world.addFixture(HOME, 75, 'live');
    assert.deepEqual(bonusOf(await world.view()), {});
  });

  // By then nobody can tell which match the double gameweek club's BPS came
  // from, so none of the three clubs is ranked. 24 is the player to watch: he
  // has the best BPS of the second match among those who could be ranked.
  function secondMatchLive(firstMatch, fields) {
    const world = oneMatch(firstMatch, { 21: 60, 22: 50, 23: 40, 31: 5, 32: 4 }, fields);
    world.players[24].team = 75;
    world.play(24, 30, 1, { bps: 15 });
    world.addFixture(HOME, 75, 'live');
    return world;
  }

  test('opponents of a double gameweek club are not handed its bonus', async () => {
    const world = secondMatchLive('final', {
      21: { bonus: 3, total_points: 5 }, 22: { bonus: 2, total_points: 4 }, 23: { bonus: 1, total_points: 3 }
    });
    const view = await world.view();
    assert.deepEqual(bonusOf(view), { 21: 3, 22: 2, 23: 1 });
    assert.deepEqual([31, 32, 24].map((id) => playerIn(view, id).points), [2, 2, 1]);
  });

  test('nor while the bonus of the first match is not confirmed', async () => {
    assert.deepEqual(bonusOf(await secondMatchLive('played').view()), {});
  });

  test('matches of other clubs keep theirs meanwhile', async () => {
    const world = secondMatchLive('played');
    world.players[11].team = 73;
    world.addFixture(73, 74, 'live');
    world.play(11, 90, 2, { bps: 12 });
    assert.deepEqual(bonusOf(await world.view()), { 11: 3 });
  });
});

describe('projected substitutions', () => {
  const benched = (world, id = 21) => world.play(id, 0, 0);

  test('the first bench player who fits comes on, in the slot of the one he replaces', async () => {
    const world = createLiveWorld();
    benched(world);
    world.play(14, 90, 6);
    const view = await world.view();
    assert.deepEqual(view.projected_subs, [{ out_id: 21, out_name: 'P21', in_id: 14, in_name: 'P14', points: 6 }]);
    assert.equal(view.total_points, 10 * 2 + 6);
    assert.equal(view.bench_points, 3 * 2);
    assert.equal(view.formation, '4-3-3');
    assert.deepEqual(idsOf(view.starting_xi), STARTING.map((id) => (id === 21 ? 14 : id)));
    assert.deepEqual(idsOf(view.bench), BENCH.map((id) => (id === 14 ? 21 : id)));
    assert.deepEqual([playerIn(view, 14).slot, playerIn(view, 14).projected], [5, true]);
    assert.deepEqual([playerIn(view, 21).slot, playerIn(view, 21).projected_out], [13, true]);
  });

  test('nobody is replaced while his match can still give him minutes', async () => {
    for (const state of ['upcoming', 'live']) {
      const world = createLiveWorld();
      benched(world);
      world.setMatch(21, state);
      assert.deepEqual(subsOf(await world.view()), [], state);
    }
  });

  // Not caught by scripts/verify-autosubs.mjs, where every match is over
  test('in the middle of the weekend only those whose matches are over are replaced', async () => {
    const world = createLiveWorld({ state: 'upcoming' });
    for (const id of [1, 11, 21, 31]) benched(world, id);
    for (const id of [2, 14, 25, 15]) {
      world.setMatch(id, 'played');
      world.play(id, 90, 5);
    }
    assert.deepEqual(subsOf(await world.view()), [], 'nobody of the eleven has played');
    world.setMatch(21, 'played');
    assert.deepEqual(subsOf(await world.view()), [[21, 14]]);
    world.setMatch(1, 'played');
    assert.deepEqual(subsOf(await world.view()), [[1, 2], [21, 14]]);
  });

  test('nor before the second match of his double gameweek', async () => {
    const world = createLiveWorld();
    benched(world);
    world.addFixture(521, 21, 'upcoming');
    assert.deepEqual(subsOf(await world.view()), []);
  });

  test('a bench player who has not played yet is passed over', async () => {
    const world = createLiveWorld();
    benched(world);
    world.play(14, 0, 0);
    world.setMatch(14, 'upcoming');
    assert.deepEqual(subsOf(await world.view()), [[21, 25]]);
  });

  test('a goalkeeper is replaced by the goalkeeper only', async () => {
    const world = createLiveWorld();
    benched(world, 1);
    assert.deepEqual(subsOf(await world.view()), [[1, 2]]);
    world.play(2, 0, 0);
    assert.deepEqual(subsOf(await world.view()), []);
  });

  test('the bench goalkeeper never replaces an outfield player', async () => {
    const world = createLiveWorld();
    benched(world);
    for (const id of [14, 25, 15]) world.play(id, 0, 0);
    assert.deepEqual(subsOf(await world.view()), []);
  });

  test('three defenders must stay: a midfielder cannot replace one', async () => {
    const world = createLiveWorld();
    benched(world, 11);
    world.play(14, 0, 0);
    // First on the bench is out, 25 would leave two defenders, 15 is a defender
    assert.deepEqual(subsOf(await world.view()), [[11, 15]]);
    world.play(15, 0, 0);
    assert.deepEqual(subsOf(await world.view()), []);
  });

  test('a forward must stay', async () => {
    const world = createLiveWorld();
    for (const id of [31, 32, 33]) benched(world, id);
    const view = await world.view();
    assert.equal(view.projected_subs.length, 2);
    assert.equal(view.starting_xi.filter((p) => p.position === 'FWD').length, 1);
    assert.equal(view.formation, '4-5-1');
  });

  test('on after the last whistle until FPL has processed the gameweek, then off', async () => {
    const world = createLiveWorld({ state: 'final' });
    benched(world);
    assert.deepEqual(subsOf(await world.view()), [[21, 14]]);
    world.processed = true;
    const view = await world.view();
    assert.deepEqual(subsOf(view), []);
    assert.equal(view.total_points, 20);
  });

  // The lineup can be a moment fresher than the game status
  test('off once the lineup carries the substitutions FPL made', async () => {
    const world = createLiveWorld({ state: 'final' });
    benched(world);
    world.subs = [{ element_in: 12, element_out: 14 }];
    assert.deepEqual(subsOf(await world.view()), []);
  });

  test('a finalized status does not stop it while a match is still on', async () => {
    const world = createLiveWorld();
    benched(world);
    world.setMatch(33, 'live');
    world.processed = true;
    assert.deepEqual(subsOf(await world.view()), [[21, 14]]);
  });

  test('a sub counts with his provisional bonus', async () => {
    const world = createLiveWorld();
    benched(world);
    world.play(14, 90, 6, { bps: 30 });
    delete world.draft[514];
    const view = await world.view();
    assert.equal(view.projected_subs[0].points, 9);
  });

  test('a starter without a match this gameweek is replaced', async () => {
    const world = createLiveWorld();
    benched(world);
    world.removeMatch(21);
    // As FPL will do it for certain, so already while others are playing
    world.setMatch(33, 'live');
    const view = await world.view();
    assert.deepEqual(subsOf(view), [[21, 14]]);
    assert.equal(playerIn(view, 21).fixture_finished, false, 'the card does not say he played');
  });

  test('one whose club is not known is left alone', async () => {
    const world = createLiveWorld();
    delete world.players[21];
    world.play(21, 0, 0);
    assert.deepEqual(subsOf(await world.view()), []);
  });
});

describe('the whole 2025/26 season', () => {
  // Real: lineups, minutes, points, official substitutions, and which clubs
  // had no match or two. Made up, since the sweep has no fixtures and no BPS:
  // the opponents, and that every match is over with its bonus confirmed. So
  // this proves the substitutions and totals, not provisional bonus or the
  // hours during matches. See helpers/server-golden.mjs.
  const viewOf = (entryId, gw, options) =>
    new LeagueDataProcessor(goldenGameweek(entryId, gw, options)).getLiveTeam(1, entryId);

  test('the blank and double gameweeks read out of the minutes fit together', () => {
    const special = (count) =>
      Object.fromEntries(GAMEWEEKS.map((gw) => [gw, clubsWithMatches(gw, count).join(' ')]).filter(([, clubs]) => clubs));
    // Whoever missed gameweek 31 or 34 played twice in 26, 33 or 36
    assert.deepEqual(special(0), { 31: 'ARS CRY MCI WOL', 34: 'BOU BHA BUR CHE LEE MCI' });
    assert.deepEqual(special(2), { 26: 'ARS WOL', 33: 'BOU BHA BUR CHE LEE MCI', 36: 'CRY MCI' });
  });

  test('gameweek 31: starters without a match are replaced as FPL did it', async () => {
    const withoutMatchOf = (subs) => subs.filter((s) => clubsWithMatches(31, 0).includes(clubOf(s.element_out)));
    const affected = sweep.entries.filter((id) => withoutMatchOf(sweep.entry_events[id][31].subs).length);
    assert.equal(affected.length, 1);
    const [entry] = affected;
    const official = sweep.entry_events[entry][31].subs;
    const withoutMatch = withoutMatchOf(official);
    assert.deepEqual([official.length, withoutMatch.length], [3, 2]);
    const view = await viewOf(entry, 31, { beforeSubs: true });
    const ids = (list) => [...list].sort((a, b) => a - b);
    assert.deepEqual(ids(view.projected_subs.map((s) => s.out_id)), ids(official.map((s) => s.element_out)));
    assert.deepEqual(ids(view.projected_subs.map((s) => s.in_id)), ids(official.map((s) => s.element_in)));
    assert.equal(view.total_points, officialPoints(entry, 31));
  });

  for (const [name, beforeSubs] of [
    ['the projection reaches the official score before FPL processes the gameweek', true],
    ['the official lineup gives the official score after it', false]
  ]) {
    test(name, async () => {
      let checked = 0;
      for (const { entry_id } of legacy.story.series) {
        for (const gw of GAMEWEEKS) {
          const { total_points } = await viewOf(entry_id, gw, { beforeSubs });
          assert.equal(total_points, officialPoints(entry_id, gw), `entry ${entry_id}, gameweek ${gw}`);
          checked += 1;
        }
      }
      assert.equal(checked, 114);
    });
  }
});
