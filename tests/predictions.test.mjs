import { importServer } from './helpers/env.mjs';
import './helpers/network.mjs';
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

const { LeagueDataProcessor } = await importServer('data-processor.js');

const ENTRIES = [
  { entry_id: 101, entry_name: 'Alpha', player_first_name: 'Ana', player_last_name: 'One' },
  { entry_id: 102, entry_name: 'Bravo', player_first_name: 'Boris', player_last_name: 'Two' },
  { entry_id: null, entry_name: 'Average' }
];

// Draft players 1-30 at club 1; the main game's ids are 1000 higher and its
// expected points come from `xp`. Alpha has players 1-15, Bravo 16-30.
function predictionsFor(xp, { down = [], draftPlayers = {}, mainPlayers = {}, currentGw = 7 } = {}) {
  const players = Object.fromEntries(
    Array.from({ length: 30 }, (_, i) => [i + 1, { id: i + 1, web_name: `P${i + 1}`, team: 1, element_type: 2 }])
  );
  const main = Object.fromEntries(
    Object.entries(xp).map(([id, epNext]) => [
      1000 + Number(id), { epNext, webName: `P${id}`, team: 1, news: '', chanceOfPlaying: null }
    ])
  );
  return new LeagueDataProcessor({
    getLeagueDetails: async () => ({ league_entries: ENTRIES }),
    getCurrentGameweek: async () => currentGw,
    getPlayersMap: async () => ({ ...players, ...draftPlayers }),
    getTeamsMap: async () => ({ 1: { short_name: 'ARS' }, 2: { short_name: 'CHE' } }),
    getExpectedPointsMap: async () => {
      if (down.includes('xp')) throw new Error('timeout');
      return { ...main, ...mainPlayers };
    },
    getEntryEvent: async (entryId, gw) => {
      assert.equal(gw, currentGw, 'the lineup is the last one FPL has');
      if (down.includes(entryId)) throw new Error('timeout');
      const first = entryId === 101 ? 1 : 16;
      return { picks: Array.from({ length: 15 }, (_, i) => ({ element: first + i, position: i + 1 })).reverse() };
    }
  }).getPredictions(9);
}

describe('predictions for the next gameweek', () => {
  test('starters and bench are added up apart, the best team ranks first', async () => {
    const { current_gw, next_gw, entries } = await predictionsFor({ 1: 2.5, 11: 3.25, 12: 1.1, 16: 10 });
    assert.deepEqual([current_gw, next_gw], [7, 8]);
    assert.deepEqual(entries.map((e) => [e.rank, e.entry_name, e.player_name, e.predicted_points, e.bench_points]), [
      [1, 'Bravo', 'Boris Two', 10, 0], [2, 'Alpha', 'Ana One', 5.8, 1.1]
    ]);
    assert.deepEqual(entries[1].starting_xi.map((p) => p.slot), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
    assert.deepEqual(entries[1].bench.map((p) => p.slot), [12, 13, 14, 15]);
  });

  test('a benched player with 4 or more expected points is pointed out', async () => {
    const { entries } = await predictionsFor({ 1: 9, 12: 3.9, 13: 4, 14: 7 });
    const alpha = entries.find((e) => e.entry_id === 101);
    assert.deepEqual(alpha.flagged_bench.map((p) => p.id).sort(), [13, 14]);
  });

  test('a player has his club, position, news and chance of playing', async () => {
    const { entries } = await predictionsFor({}, {
      mainPlayers: { 1001: { epNext: 3, webName: 'p1', team: 1, news: 'Knock', chanceOfPlaying: 75 } }
    });
    assert.deepEqual(entries.find((e) => e.entry_id === 101).starting_xi[0], {
      id: 1, name: 'P1', team: 'ARS', position: 'DEF', ep_next: 3, chance_of_playing: 75, news: 'Knock', slot: 1
    });
  });

  test('a namesake at another club does not lend his points', async () => {
    const { entries } = await predictionsFor({ 1: 2 }, { mainPlayers: { 1999: { epNext: 9, webName: 'P1', team: 2 } } });
    assert.equal(entries.find((e) => e.entry_id === 101).predicted_points, 2);
  });

  test('without expected points the teams are still listed', async () => {
    const { entries } = await predictionsFor({ 1: 5 }, { down: ['xp'] });
    assert.deepEqual(entries.map((e) => [e.predicted_points, e.starting_xi.length]), [[0, 11], [0, 11]]);
  });

  test('a manager whose lineup fails is left out', async () => {
    const { entries } = await predictionsFor({ 1: 5 }, { down: [102] });
    assert.deepEqual(entries.map((e) => [e.entry_id, e.rank]), [[101, 1]]);
  });
});
