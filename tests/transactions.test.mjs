import { importServer } from './helpers/env.mjs';
import './helpers/network.mjs';
import { eventLive, leagueEntries, legacy } from './helpers/server-golden.mjs';
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

const { LeagueDataProcessor } = await importServer('data-processor.js');

const ENTRIES = [
  { entry_id: 101, entry_name: 'Alpha', player_first_name: 'Ana', player_last_name: 'One' },
  { entry_id: 102, entry_name: 'Bravo', player_first_name: 'Boris', player_last_name: 'Two' },
  { entry_id: null, entry_name: 'Average' }
];

let nextId = 1;
const move = (entry, event, element_in, element_out, fields = {}) => ({
  id: nextId++, entry, event, element_in, element_out, kind: 'w', result: 'a',
  added: `2026-09-${String(event).padStart(2, '0')}T10:00:00Z`, ...fields
});

// Player n scores n points every gameweek unless `points` says otherwise
function analyse(transactions, { currentGw = 5, points = {}, down = [], entries = ENTRIES, client = {} } = {}) {
  return new LeagueDataProcessor({
    getTransactions: async () => ({ transactions }),
    getLeagueDetails: async () => ({ league_entries: entries }),
    getPlayersMap: async () =>
      Object.fromEntries(Array.from({ length: 30 }, (_, i) => [i + 1, { web_name: `P${i + 1}`, element_type: 3, team: 1 }])),
    getTeamsMap: async () => ({ 1: { short_name: 'ARS' } }),
    getCurrentGameweek: async () => currentGw,
    getEventLive: async (gw) => {
      if (down.includes(gw)) throw new Error('timeout');
      return {
        elements: Object.fromEntries(
          Array.from({ length: 30 }, (_, i) => [i + 1, { stats: { total_points: points[i + 1]?.[gw - 1] ?? i + 1 } }])
        )
      };
    },
    ...client
  }).getTransactionsAnalysis(9);
}
const windowOf = (h) => [h.start_gw, h.end_gw, h.points_in, h.points_out, h.net_gain];
const managerOf = (result, id) => result.managers.find((m) => m.entry_id === id);

describe('what a move was worth', () => {
  test('counted from the gameweek of the move to today', async () => {
    const { best_pickups: [pickup] } = await analyse([move(101, 3, 10, 4)]);
    assert.deepEqual(windowOf(pickup), [3, 5, 30, 12, 18]);
    assert.equal(pickup.points_after_drop, 12);
    assert.deepEqual(pickup.player_in, { id: 10, name: 'P10', position: 'MID', team: 'ARS' });
    assert.deepEqual([pickup.entry_id, pickup.entry_name, pickup.manager, pickup.gw], [101, 'Alpha', 'Ana One', 3]);
  });

  test('stops the gameweek before the same manager drops the player', async () => {
    const [first, second] = [move(101, 2, 10, 4), move(101, 4, 5, 10)];
    const { best_pickups } = await analyse([second, first]);
    const of = (id) => best_pickups.find((h) => h.transaction_id === id);
    assert.deepEqual(windowOf(of(first.id)), [2, 3, 20, 8, 12]);
    assert.deepEqual(windowOf(of(second.id)), [4, 5, 10, 20, -10]);
    assert.equal(of(first.id).points_after_drop, 16, 'the dropped player is followed to today');
  });

  test('another manager dropping him changes nothing', async () => {
    const pickup = move(101, 2, 10, 4);
    const { best_pickups } = await analyse([pickup, move(102, 4, 5, 10)]);
    assert.equal(best_pickups.find((h) => h.transaction_id === pickup.id).end_gw, 5);
  });

  test('a refused drop does not end the ownership', async () => {
    const { best_pickups: [pickup] } = await analyse([move(101, 2, 10, 4), move(101, 4, 5, 10, { result: 'di' })]);
    assert.equal(pickup.end_gw, 5);
  });

  test('picked up and dropped in the same gameweek is worth nothing', async () => {
    const pickup = move(101, 3, 10, 4, { added: '2026-09-03T10:00:00Z' });
    const drop = move(101, 3, 6, 10, { added: '2026-09-03T12:00:00Z' });
    const { best_pickups } = await analyse([drop, pickup]);
    assert.deepEqual(windowOf(best_pickups.find((h) => h.transaction_id === pickup.id)), [3, 2, 0, 0, 0]);
  });

  test('a move for the next gameweek has no points yet', async () => {
    const { best_pickups: [pickup] } = await analyse([move(101, 6, 10, 4)]);
    assert.deepEqual([pickup.points_in, pickup.points_out, pickup.net_gain, pickup.points_after_drop], [0, 0, 0, 0]);
  });
});

describe('best and worst', () => {
  test('five best pickups by gain and five worst drops by what the player did next', async () => {
    const moves = [11, 12, 13, 14, 15, 16, 17].map((id, i) => move(101, 5, id, i + 1));
    const { best_pickups, worst_drops } = await analyse(moves.map((m, i) => ({ ...m, element_out: 7 - i })));
    assert.deepEqual(best_pickups.map((h) => h.player_in.id), [17, 16, 15, 14, 13]);
    assert.deepEqual(worst_drops.map((h) => h.player_out.id), [7, 6, 5, 4, 3]);
  });
});

describe('managers', () => {
  const moves = [
    move(101, 2, 10, 4), move(101, 2, 11, 5, { result: 'di' }), move(101, 2, 12, 6, { kind: 'f' }),
    move(101, 4, 13, 7), move(102, 3, 14, 8, { kind: 'f' })
  ];

  test('moves, refusals and waiver success', async () => {
    const result = await analyse(moves);
    const { total_net_gain, ...alpha } = managerOf(result, 101);
    assert.deepEqual(alpha, {
      entry_id: 101, entry_name: 'Alpha', manager: 'Ana One', total_moves: 4, accepted: 3, denied: 1,
      waivers: 3, waivers_accepted: 2, waiver_success_rate: 67, busiest_gw: 2, busiest_gw_count: 3
    });
    // (10-4)*4 + (12-6)*4 + (13-7)*2
    assert.equal(total_net_gain, 60);
    assert.deepEqual(result.managers.map((m) => m.entry_id), [101, 102]);
  });

  test('no waivers means no success rate rather than 0%', async () => {
    assert.equal(managerOf(await analyse(moves), 102).waiver_success_rate, null);
  });

  test('the earlier gameweek is the busiest on a tie', async () => {
    const result = await analyse([move(101, 5, 10, 4), move(101, 3, 11, 5)]);
    assert.deepEqual([managerOf(result, 101).busiest_gw, managerOf(result, 101).busiest_gw_count], [3, 1]);
  });

  test('a manager without moves is listed with zeros', async () => {
    const quiet = managerOf(await analyse([]), 102);
    assert.deepEqual([quiet.total_moves, quiet.busiest_gw, quiet.total_net_gain], [0, null, 0]);
  });

  test('moves of someone no longer in the league stay in the feed only', async () => {
    const result = await analyse([move(999, 3, 10, 4)]);
    assert.deepEqual(result.managers.map((m) => m.total_moves), [0, 0]);
    assert.equal(result.feed.length, 1);
  });
});

test('the feed is newest first with a readable kind and the gain of accepted moves', async () => {
  const transactions = [
    move(101, 2, 10, 4, { added: '2026-09-02T10:00:00Z' }),
    move(102, 3, 11, 5, { added: '2026-09-04T10:00:00Z', kind: 'f' }),
    move(101, 3, 12, 6, { added: '2026-09-03T10:00:00Z', result: 'di' })
  ];
  const order = transactions.map((m) => m.id);
  const { feed, current_gw } = await analyse(transactions);
  assert.equal(current_gw, 5);
  assert.deepEqual(feed.map((f) => [f.entry_name, f.kind_label, f.accepted, f.net_gain]), [
    ['Bravo', 'Free Agent', true, 18], ['Alpha', 'Waiver', false, null], ['Alpha', 'Waiver', true, 24]
  ]);
  assert.deepEqual(transactions.map((m) => m.id), order, 'the cached list keeps its order');
});

test('both shapes FPL uses for live points are read', async () => {
  const client = {
    getEventLive: async () => ({ elements: [{ id: 10, stats: { total_points: 7 } }, { id: 4 }] })
  };
  const { best_pickups: [pickup] } = await analyse([move(101, 4, 10, 4)], { client });
  assert.deepEqual(windowOf(pickup), [4, 5, 14, 0, 14]);
});

// The route keeps the result for 6 hours
test('a gameweek that failed to load is not counted as zero points', async () => {
  await assert.rejects(analyse([move(101, 3, 10, 4)], { down: [4] }), /points of gameweek 4/);
});

test('the stored 2025/26 pickups and drops have the points FPL published', async () => {
  const stored = [...legacy.transfers.best_pickups, ...legacy.transfers.worst_drops];
  for (const h of stored) {
    const transactions = [move(h.entry_id, h.gw, h.player_in.id, h.player_out.id, { id: h.transaction_id, kind: h.kind })];
    if (h.end_gw < 38) transactions.push(move(h.entry_id, h.end_gw + 1, 9999, h.player_in.id, { added: '2030-01-01' }));
    const result = await analyse(transactions, {
      currentGw: 38, entries: leagueEntries, client: { getEventLive: async (gw) => eventLive(gw) }
    });
    const again = result.best_pickups.find((p) => p.transaction_id === h.transaction_id);
    assert.deepEqual(
      [...windowOf(again), again.points_after_drop], [...windowOf(h), h.points_after_drop], `move ${h.transaction_id}`
    );
  }
});
