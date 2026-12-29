import { importServer } from './helpers/env.mjs';
import './helpers/network.mjs';
import { leagueEntries, legacy } from './helpers/server-golden.mjs';
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

const { LeagueDataProcessor } = await importServer('data-processor.js');

const ENTRIES = [
  { id: 11, entry_id: 101, entry_name: 'Alpha', player_first_name: 'Ana', player_last_name: 'One', short_name: 'AO' },
  { id: 12, entry_id: 102, entry_name: 'Bravo', player_first_name: 'Boris', player_last_name: 'Two', short_name: 'BT' },
  { id: 13, entry_id: 103, entry_name: 'Charlie', player_first_name: 'Ceca', player_last_name: 'Three', short_name: 'CT' }
];

const processorFor = (details) =>
  new LeagueDataProcessor({
    getLeagueDetails: async (leagueId) => {
      assert.equal(leagueId, 9);
      return details;
    }
  });
const standingsOf = (standings, league_entries = ENTRIES) => processorFor({ standings, league_entries }).getLeagueStandings(9);

describe('standings', () => {
  test('rows are joined to managers by the league entry id and ordered by rank', async () => {
    const rows = await standingsOf([
      { league_entry: 13, rank: 3, last_rank: 3, event_total: 30, total: 300 },
      { league_entry: 11, rank: 2, last_rank: 1, event_total: 45, total: 500 },
      {
        league_entry: 12, rank: 1, last_rank: 2, event_total: 60, total: 510,
        matches_won: 4, matches_drawn: 3, matches_lost: 2, points_for: 700, points_against: 600
      }
    ]);
    assert.deepEqual(rows.map((r) => r.entry_id), [102, 101, 103]);
    assert.deepEqual(rows[0], {
      rank: 1, movement: 'up', entry_id: 102, entry_name: 'Bravo', player_name: 'Boris Two', short_name: 'BT',
      gw_points: 60, total_points: 510, matches_won: 4, matches_drawn: 3, matches_lost: 2, points_for: 700, points_against: 600
    });
    assert.deepEqual(rows.map((r) => r.movement), ['up', 'down', 'same']);
  });

  test('before FPL ranks anybody the order of the list is used', async () => {
    const rows = await standingsOf([{ league_entry: 12 }, { league_entry: 11, rank: null, last_rank: null, total: null }]);
    assert.deepEqual(rows.map((r) => [r.entry_id, r.rank, r.movement, r.total_points, r.gw_points]), [
      [102, 1, 'same', 0, 0], [101, 2, 'same', 0, 0]
    ]);
  });

  test('a row without a known manager is kept', async () => {
    const [row] = await standingsOf([{ league_entry: 99, rank: 1, total: 10 }]);
    assert.deepEqual([row.entry_id, row.entry_name, row.player_name, row.total_points], [99, 'Unknown', '', 10]);
  });

  test('an undrafted league has an empty table', async () => {
    assert.deepEqual(await processorFor({}).getLeagueStandings(9), []);
  });

  test('the 2025/26 table comes out as it was stored', async () => {
    const entries = leagueEntries.map((e, i) => ({
      ...e, id: i + 1, short_name: legacy.standings.find((s) => s.entry_id === e.entry_id).short_name
    }));
    const lastRank = (s) => s.rank + { up: 1, same: 0, down: -1 }[s.movement];
    const raw = legacy.standings.map((s) => ({
      league_entry: entries.find((e) => e.entry_id === s.entry_id).id,
      rank: s.rank, last_rank: lastRank(s), event_total: s.gw_points, total: s.total_points
    }));
    assert.deepEqual(await standingsOf(raw.reverse(), entries), legacy.standings);
  });
});

describe('league info', () => {
  test('name and the id that was asked for', async () => {
    assert.deepEqual(await processorFor({ league: { name: 'Test League', id: 1 } }).getLeagueInfo(9), { name: 'Test League', id: 9 });
  });

  test('a league without a name', async () => {
    assert.deepEqual(await processorFor({}).getLeagueInfo(9), { name: 'Unknown League', id: 9 });
  });
});

test('a month is not complete while FPL does not say its last gameweek is settled', async () => {
  const processor = new LeagueDataProcessor({
    getLeagueDetails: async () => ({ league_entries: ENTRIES.slice(0, 1) }),
    getGameweekDates: async () => Object.fromEntries([1, 2].map((gw) => [gw, { month: 'August', monthNum: 8, year: 2026 }])),
    getGameweekState: async () => ({ current_gw: 2, finished: false }),
    getEntryHistory: async () => ({ history: [{ event: 1, points: 40 }, { event: 2, points: 50 }] })
  });
  const [august] = await processor.getMonthlyPoints(9);
  assert.deepEqual([august.total_gws, august.played_gws], [2, 1]);
});
