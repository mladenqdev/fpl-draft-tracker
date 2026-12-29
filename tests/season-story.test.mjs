import { importServer } from './helpers/env.mjs';
import './helpers/network.mjs';
import { leagueEntries, legacy, officialPoints, GAMEWEEKS } from './helpers/server-golden.mjs';
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

const { LeagueDataProcessor } = await importServer('data-processor.js');

const MANAGERS = [
  { entry_id: 101, entry_name: 'Alpha', player_first_name: 'Ana', player_last_name: 'One' },
  { entry_id: 102, entry_name: 'Bravo', player_first_name: 'Boris', player_last_name: 'Two' },
  { entry_id: 103, entry_name: 'Charlie', player_first_name: 'Ceca', player_last_name: 'Three' }
];
const ref = (id) => {
  const m = MANAGERS.find((x) => x.entry_id === id);
  return { entry_id: id, entry_name: m.entry_name, manager: `${m.player_first_name} ${m.player_last_name}` };
};

function processorFor({ points, currentGw, finished = true, managers = MANAGERS, monthOf = () => [9, 'September'], down = new Set() }) {
  return new LeagueDataProcessor({
    getLeagueDetails: async () => ({ league_entries: managers }),
    getGameweekState: async () => ({ current_gw: currentGw ?? points[managers[0].entry_id].length, finished }),
    getGameweekDates: async () => {
      if (down.has('dates')) throw new Error('dates down');
      return Object.fromEntries(
        GAMEWEEKS.map((gw) => {
          const [monthNum, month, year = 2026] = monthOf(gw);
          return [gw, { month, monthNum, year }];
        })
      );
    },
    getEntryHistory: async (entryId) => {
      if (down.has(entryId)) throw new Error('timeout');
      return { history: points[entryId].map((p, i) => ({ event: i + 1, points: p })) };
    }
  });
}
const storyOf = (setup) => processorFor(setup).getSeasonStory(1);

describe('race series', () => {
  test('points per gameweek and the running total', async () => {
    const story = await storyOf({ points: { 101: [10, 20, 5], 102: [12, 0, 9], 103: [1, 2, 3] } });
    assert.equal(story.current_gw, 3);
    assert.deepEqual(story.gws, [1, 2, 3]);
    assert.deepEqual(story.series[0], { ...ref(101), color_index: 0, gw_points: [10, 20, 5], cumulative: [10, 30, 35] });
    assert.deepEqual(story.series.map((s) => [s.entry_id, s.color_index, s.cumulative]), [
      [101, 0, [10, 30, 35]], [102, 1, [12, 12, 21]], [103, 2, [1, 3, 6]]
    ]);
  });

  test('stops at the current gameweek', async () => {
    const story = await storyOf({ points: { 101: [10, 20, 5], 102: [1, 1, 99], 103: [0, 0, 0] }, currentGw: 2 });
    assert.deepEqual(story.series.map((s) => s.gw_points), [[10, 20], [1, 1], [0, 0]]);
    assert.equal(story.records.highest_gw.points, 20);
  });

  test('a manager who joined late has no points for the weeks he missed', async () => {
    const processor = processorFor({ points: { 101: [10, 20], 102: [5, 5], 103: [1, 1] } });
    const { client } = processor;
    const original = client.getEntryHistory;
    client.getEntryHistory = async (id) => (id === 102 ? { history: [{ event: 2, points: 30 }] } : original(id));
    const { series, records } = await processor.getSeasonStory(1);
    assert.deepEqual(series[1].gw_points, [0, 30]);
    assert.deepEqual(records.lowest_gw, { ...ref(103), gw: 1, points: 1 }, 'the week he missed is not his record');
  });

  test('a free place in the league is left out', async () => {
    const story = await storyOf({
      points: { 101: [10], 102: [5] },
      managers: [MANAGERS[0], { entry_id: null, entry_name: 'Average' }, MANAGERS[1]]
    });
    assert.deepEqual(story.series.map((s) => s.entry_id), [101, 102]);
  });

  test('before the season there are no records', async () => {
    const story = await storyOf({ points: { 101: [], 102: [], 103: [] }, currentGw: 0 });
    assert.deepEqual(story.gws, []);
    assert.deepEqual(story.records, {
      highest_gw: null, lowest_gw: null, longest_streak: null, biggest_lead: null, best_month: null,
      weeks_at_top: [101, 102, 103].map((id) => ({ ...ref(id), count: 0 }))
    });
  });
});

describe('records', () => {
  test('highest and lowest gameweek, the earlier one on a tie', async () => {
    const { records } = await storyOf({ points: { 101: [50, 70, 20], 102: [30, 20, 70], 103: [40, 40, 40] } });
    assert.deepEqual(records.highest_gw, { ...ref(101), gw: 2, points: 70 });
    assert.deepEqual(records.lowest_gw, { ...ref(101), gw: 3, points: 20 });
  });

  test('weeks at the top follow the running total and are shared when level', async () => {
    // Running totals: 10/20/30, 10/15/40, 5/10/15
    const { records } = await storyOf({ points: { 101: [10, 10, 10], 102: [10, 5, 25], 103: [5, 5, 5] } });
    assert.deepEqual(records.weeks_at_top.map((w) => [w.entry_id, w.count]), [[101, 2], [102, 2], [103, 0]]);
  });

  test('the biggest lead is over the second, not the last', async () => {
    // Leads: 5 in gameweek 1, 20 in gameweek 2, 10 in gameweek 3
    const { records } = await storyOf({ points: { 101: [30, 40, 10], 102: [25, 25, 20], 103: [0, 0, 0] } });
    assert.deepEqual(records.biggest_lead, { ...ref(101), gw: 2, gap: 20 });
  });

  test('the longest run of gameweek wins', async () => {
    const { records } = await storyOf({ points: { 101: [9, 1, 1, 1, 9], 102: [1, 9, 9, 9, 1], 103: [0, 0, 0, 0, 0] } });
    assert.deepEqual(records.longest_streak, { ...ref(102), length: 3, start_gw: 2, end_gw: 4 });
  });

  test('a shared gameweek win ends the run', async () => {
    const { records } = await storyOf({ points: { 101: [9, 9, 9, 9], 102: [1, 9, 1, 1], 103: [0, 0, 0, 0] } });
    assert.deepEqual(records.longest_streak, { ...ref(101), length: 2, start_gw: 3, end_gw: 4 });
  });

  test('the best month is the best winner of any month', async () => {
    const { records } = await storyOf({
      points: { 101: [40, 40, 10], 102: [10, 10, 70], 103: [0, 0, 0] },
      monthOf: (gw) => (gw < 3 ? [9, 'September'] : [10, 'October'])
    });
    assert.deepEqual(records.best_month, { ...ref(101), month_name: 'September 2026', points: 80 });
  });

  test('without the calendar there is no story, rather than one without the best month', async () => {
    await assert.rejects(storyOf({ points: { 101: [40], 102: [10], 103: [0] }, down: new Set(['dates']) }), /dates down/);
  });

  // From the deadline on FPL has a row for the gameweek, with 0 or partial points
  test('a gameweek still being played is on the chart but holds no record', async () => {
    const setup = { points: { 101: [50, 40, 0], 102: [30, 45, 99], 103: [35, 60, 7] }, currentGw: 3 };
    const story = await storyOf({ ...setup, finished: false });
    assert.deepEqual(story.gws, [1, 2, 3]);
    assert.deepEqual(story.series.map((s) => s.cumulative), [[50, 90, 90], [30, 75, 174], [35, 95, 102]]);
    assert.deepEqual(story.records, {
      highest_gw: { ...ref(103), gw: 2, points: 60 },
      lowest_gw: { ...ref(102), gw: 1, points: 30 },
      weeks_at_top: [{ ...ref(101), count: 1 }, { ...ref(103), count: 1 }, { ...ref(102), count: 0 }],
      longest_streak: { ...ref(101), length: 1, start_gw: 1, end_gw: 1 },
      biggest_lead: { ...ref(101), gw: 1, gap: 15 },
      best_month: { ...ref(103), month_name: 'September 2026', points: 95 }
    });

    const { records } = await storyOf(setup);
    assert.deepEqual(records.lowest_gw, { ...ref(101), gw: 3, points: 0 });
    assert.deepEqual(records.highest_gw, { ...ref(102), gw: 3, points: 99 });
    assert.equal(records.best_month.points, 174);
  });

  test('during the first gameweek there are no records yet', async () => {
    const { series, records } = await storyOf({ points: { 101: [5], 102: [9], 103: [0] }, finished: false });
    assert.deepEqual(series.map((s) => s.gw_points), [[5], [9], [0]]);
    assert.deepEqual([records.highest_gw, records.lowest_gw, records.best_month, records.biggest_lead], [null, null, null, null]);
  });

  test('a manager whose history fails is not silently left out', async () => {
    await assert.rejects(
      storyOf({ points: { 101: [10], 102: [50], 103: [5] }, down: new Set([102]) }), /every manager's points/
    );
  });
});

test('the 2025/26 season comes out as the Legacy tab stores it', async () => {
  // Last gameweek of each month from August to May; the season has 38
  const months = [
    [3, 8, 'August', 2025], [6, 9, 'September', 2025], [9, 10, 'October', 2025], [13, 11, 'November', 2025],
    [19, 12, 'December', 2025], [24, 1, 'January', 2026], [28, 2, 'February', 2026], [31, 3, 'March', 2026],
    [34, 4, 'April', 2026], [38, 5, 'May', 2026]
  ];
  const story = await storyOf({
    points: Object.fromEntries(
      leagueEntries.map(({ entry_id }) => [entry_id, GAMEWEEKS.map((gw) => officialPoints(entry_id, gw))])
    ),
    managers: leagueEntries,
    monthOf: (gw) => months.find(([last]) => gw <= last).slice(1)
  });
  assert.deepEqual(story, legacy.story);
});
