import { importServer } from './helpers/env.mjs';
import './helpers/network.mjs';
import { leagueEntries, legacy } from './helpers/server-golden.mjs';
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

const { LeagueDataProcessor } = await importServer('data-processor.js');

const ENTRIES = [
  { entry_id: 101, entry_name: 'Alpha', player_first_name: 'Ana', player_last_name: 'One' },
  { entry_id: 102, entry_name: 'Bravo', player_first_name: 'Boris', player_last_name: 'Two' }
];
const TEAMS = { 1: { short_name: 'ARS' }, 2: { short_name: 'CHE' } };

// Two managers, snake order. `points` are the season points in pick order.
function choicesFor(points) {
  return points.map((_, i) => {
    const round = Math.floor(i / 2) + 1;
    const first = i % 2 === 0;
    return { index: i + 1, round, pick: (i % 2) + 1, entry: first === (round % 2 === 1) ? 101 : 102, element: i + 1, was_auto: false };
  });
}
const playersFor = (points) =>
  Object.fromEntries(
    points.map((total_points, i) => [i + 1, { web_name: `P${i + 1}`, element_type: (i % 4) + 1, team: (i % 2) + 1, total_points }])
  );

function recapOf(points, { currentGw = 20, choices = choicesFor(points), players = playersFor(points), entries = ENTRIES } = {}) {
  return new LeagueDataProcessor({
    getDraftChoices: async () => ({ choices }),
    getLeagueDetails: async () => ({ league_entries: entries }),
    getPlayersMap: async () => players,
    getTeamsMap: async () => TEAMS,
    getCurrentGameweek: async () => currentGw
  }).getDraftRecap(9);
}
const allPicks = (recap) => recap.rounds.flatMap((r) => r.picks);

describe('draft board', () => {
  test('picks are grouped by round in overall order, whatever order FPL sends', async () => {
    const points = [10, 20, 30, 40, 50, 60];
    const choices = choicesFor(points).reverse();
    const recap = await recapOf(points, { choices });
    assert.deepEqual(recap.rounds.map((r) => [r.round, r.picks.map((p) => p.pick)]), [[1, [1, 2]], [2, [3, 4]], [3, [5, 6]]]);
    assert.equal(choices[0].index, 6, 'the cached list keeps its order');
  });

  test('a pick has the player, his club and who took him', async () => {
    const [pick] = allPicks(await recapOf([10, 20]));
    assert.deepEqual(pick, {
      pick: 1, round: 1, entry_id: 101, entry_name: 'Alpha', manager: 'Ana One', element: 1, name: 'P1',
      position: 'GK', team: 'ARS', season_points: 10, points_rank: 2, value: -1, was_auto: false,
      is_steal: false, is_bust: true
    });
  });

  test('value is how much later a player went than his points deserve', async () => {
    const picks = allPicks(await recapOf([10, 30, 20, 40]));
    assert.deepEqual(picks.map((p) => [p.pick, p.points_rank, p.value]), [[1, 4, -3], [2, 2, 0], [3, 3, 0], [4, 1, 3]]);
  });

  test('managers are listed in draft order with their totals and auto picks', async () => {
    const points = [10, 20, 30, 40];
    const choices = choicesFor(points);
    choices[2].was_auto = true;
    choices[1].was_auto = true;
    const { managers } = await recapOf(points, { choices });
    assert.deepEqual(managers, [
      { entry_id: 101, entry_name: 'Alpha', manager: 'Ana One', draft_position: 1, total_drafted_points: 50, auto_picks: 0 },
      { entry_id: 102, entry_name: 'Bravo', manager: 'Boris Two', draft_position: 2, total_drafted_points: 50, auto_picks: 2 }
    ]);
  });

  test('a manager who left the league keeps the name from the draft', async () => {
    const choices = [{ ...choicesFor([1])[0], entry: 555, entry_name: 'Gone FC', player_first_name: 'Old', player_last_name: 'Hand' }];
    const [pick] = allPicks(await recapOf([1], { choices }));
    assert.deepEqual([pick.entry_name, pick.manager], ['Gone FC', 'Old Hand']);
  });

  test('a player FPL has removed is shown as Unknown with no points', async () => {
    const points = [10, 20];
    const players = playersFor(points);
    delete players[2];
    const pick = allPicks(await recapOf(points, { players }))[1];
    assert.deepEqual([pick.name, pick.position, pick.team, pick.season_points, pick.points_rank], ['Unknown', '', '', 0, 2]);
  });

  test('before the draft there is an empty board', async () => {
    const recap = await recapOf([], { currentGw: 0 });
    assert.deepEqual([recap.rounds, recap.managers, recap.steals, recap.busts], [[], [], [], []]);
    assert.equal(recap.league_id, 9);
  });
});

describe('steals and busts', () => {
  const reversed = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];

  test('the three best and three worst, most extreme first', async () => {
    const recap = await recapOf(reversed);
    assert.deepEqual(recap.steals.map((p) => [p.pick, p.value]), [[10, 9], [9, 7], [8, 5]]);
    assert.deepEqual(recap.busts.map((p) => [p.pick, p.value]), [[1, -9], [2, -7], [3, -5]]);
    const marked = (flag) => allPicks(recap).filter((p) => p[flag]).map((p) => p.pick);
    assert.deepEqual([marked('is_steal'), marked('is_bust')], [[8, 9, 10], [1, 2, 3]]);
  });

  test('a player taken exactly where he belongs is neither', async () => {
    const recap = await recapOf([40, 30, 20, 10]);
    assert.deepEqual([recap.steals, recap.busts], [[], []]);
  });

  test('are judged from gameweek 19 on', async () => {
    const early = await recapOf(reversed, { currentGw: 18 });
    assert.deepEqual([early.hindsight_available, early.steals, early.busts], [false, [], []]);
    assert.ok(allPicks(early).every((p) => !p.is_steal && !p.is_bust));
    const mid = await recapOf(reversed, { currentGw: 19 });
    assert.deepEqual([mid.hindsight_available, mid.hindsight_from_gw, mid.steals.length], [true, 19, 3]);
  });
});

test('the 2025/26 draft comes out as the Legacy tab stores it', async () => {
  const picks = legacy.draft.rounds.flatMap((r) => r.picks);
  const clubs = [...new Set(picks.map((p) => p.team))];
  const types = { GK: 1, DEF: 2, MID: 3, FWD: 4 };
  const recap = await new LeagueDataProcessor({
    getDraftChoices: async () => ({
      choices: picks.map((p) => ({ index: p.pick, round: p.round, entry: p.entry_id, element: p.element, was_auto: p.was_auto })).reverse()
    }),
    getLeagueDetails: async () => ({ league_entries: leagueEntries }),
    getPlayersMap: async () =>
      Object.fromEntries(
        picks.map((p) => [
          p.element,
          { web_name: p.name, element_type: types[p.position], team: clubs.indexOf(p.team), total_points: p.season_points }
        ])
      ),
    getTeamsMap: async () => Object.fromEntries(clubs.map((short_name, id) => [id, { short_name }])),
    getCurrentGameweek: async () => 38
  }).getDraftRecap(legacy.league_id);
  assert.deepEqual(recap, legacy.draft);
});
