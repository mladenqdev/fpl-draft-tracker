import { importServer } from './helpers/env.mjs';
import './helpers/network.mjs';
import { GAMEWEEKS, eventLive, leagueEntries, officialPoints, pointsOf, sweep } from './helpers/server-golden.mjs';
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

const { LeagueDataProcessor } = await importServer('data-processor.js');

const ENTRIES = [
  { entry_id: 101, entry_name: 'Alpha', player_first_name: 'Ana', player_last_name: 'One' },
  { entry_id: 102, entry_name: 'Bravo', player_first_name: 'Boris', player_last_name: 'Two' },
  { entry_id: null, entry_name: 'Average' }
];

// Players 1 to 15 in slots 1 to 15. `bench` is { entry: [[four points] per gameweek] }.
function benchOf(bench, { lineupDown = [], noLineup = [], liveDown = [] } = {}) {
  const currentGw = bench[101].length;
  const offset = { 101: 0, 102: 100 };
  return new LeagueDataProcessor({
    getLeagueDetails: async () => ({ league_entries: ENTRIES }),
    getCurrentGameweek: async () => currentGw,
    getPlayersMap: async () => Object.fromEntries([12, 13, 14, 15].map((id) => [id, { web_name: `P${id}` }])),
    getEventLive: async (gw) => {
      if (liveDown.includes(gw)) throw new Error('timeout');
      const elements = {};
      for (const [entry, weeks] of Object.entries(bench)) {
        for (let slot = 1; slot <= 15; slot++) {
          elements[offset[entry] + slot] = { stats: { total_points: slot <= 11 ? 50 : weeks[gw - 1][slot - 12] } };
        }
      }
      return { elements };
    },
    getEntryEvent: async (entry, gw) => {
      if (lineupDown.includes(`${entry}:${gw}`)) throw new Error('timeout');
      if (noLineup.includes(`${entry}:${gw}`)) throw Object.assign(new Error('404'), { response: { status: 404 } });
      return { picks: Array.from({ length: 15 }, (_, i) => ({ element: offset[entry] + i + 1, position: i + 1 })) };
    }
  }).getBenchPoints(9);
}

describe('points left on the bench', () => {
  const bench = { 101: [[1, 2, 3, 0], [0, 0, 0, 0], [10, 0, -1, 0]], 102: [[5, 5, 5, 5], [1, 0, 0, 0], [2, 0, 0, 1]] };

  test('slots 12 to 15 are added up per gameweek and for the season', async () => {
    const { current_gw, entries } = await benchOf(bench);
    assert.equal(current_gw, 3);
    const alpha = entries.find((e) => e.entry_id === 101);
    assert.deepEqual(alpha.gameweeks.map((g) => [g.gw, g.bench_points]), [[1, 6], [2, 0], [3, 9]]);
    assert.deepEqual(alpha.gameweeks[2].players, [
      { name: 'P12', points: 10 }, { name: 'P13', points: 0 }, { name: 'P14', points: -1 }, { name: 'P15', points: 0 }
    ]);
    assert.deepEqual([alpha.total_bench_points, alpha.avg_bench_points], [15, 5]);
    assert.deepEqual([alpha.worst_gw, alpha.worst_gw_points], [3, 9]);
  });

  test('the most wasted points rank first', async () => {
    const { entries } = await benchOf(bench);
    assert.deepEqual(entries.map((e) => [e.rank, e.entry_name, e.player_name, e.total_bench_points]), [
      [1, 'Bravo', 'Boris Two', 24], [2, 'Alpha', 'Ana One', 15]
    ]);
  });

  test('the average has one decimal', async () => {
    const { entries } = await benchOf({ 101: [[1, 0, 0, 0], [1, 0, 0, 0], [0, 0, 0, 0]], 102: [[0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0]] });
    assert.deepEqual(entries.map((e) => e.avg_bench_points), [0.7, 0]);
    assert.deepEqual([entries[1].worst_gw, entries[1].worst_gw_points], [null, 0]);
  });

  test('a player FPL no longer lists keeps his points', async () => {
    const { entries } = await benchOf(bench);
    assert.deepEqual(entries[0].gameweeks[0].players[0], { name: 'Player 112', points: 5 });
  });

  test('before the season everybody has an empty record', async () => {
    const { entries } = await benchOf({ 101: [], 102: [] });
    assert.deepEqual(entries.map((e) => [e.total_bench_points, e.avg_bench_points, e.gameweeks]), [[0, 0, []], [0, 0, []]]);
  });

  test('a gameweek a manager had no lineup in is left out of his average', async () => {
    const { entries } = await benchOf(bench, { noLineup: ['101:2'] });
    const alpha = entries.find((e) => e.entry_id === 101);
    assert.deepEqual(alpha.gameweeks.map((g) => g.gw), [1, 3]);
    assert.equal(alpha.avg_bench_points, 7.5);
  });

  // The route keeps the result for 6 hours
  test('a gameweek whose lineup fails to load is an error, not a week without a bench', async () => {
    await assert.rejects(benchOf(bench, { lineupDown: ['101:2'] }), /lineups of gameweek 2/);
  });

  test('a gameweek whose points fail to load is an error, not a bench of zero', async () => {
    await assert.rejects(benchOf(bench, { liveDown: [1] }), /points of gameweek 1/);
  });
});

test('2025/26: bench plus official score is what the whole squad scored', async () => {
  const { entries } = await new LeagueDataProcessor({
    getLeagueDetails: async () => ({ league_entries: leagueEntries }),
    getCurrentGameweek: async () => 38,
    getPlayersMap: async () => ({}),
    getEventLive: async (gw) => eventLive(gw),
    getEntryEvent: async (entryId, gw) => sweep.entry_events[entryId][gw]
  }).getBenchPoints(1);
  assert.equal(entries.length, 3);
  for (const { entry_id, gameweeks, total_bench_points } of entries) {
    const expected = GAMEWEEKS.map((gw) => {
      const squad = sweep.entry_events[entry_id][gw].picks.reduce((sum, p) => sum + pointsOf(p.element, gw), 0);
      return squad - officialPoints(entry_id, gw);
    });
    assert.deepEqual(gameweeks.map((g) => g.bench_points), expected, `entry ${entry_id}`);
    assert.equal(total_bench_points, expected.reduce((a, b) => a + b, 0));
  }
});
