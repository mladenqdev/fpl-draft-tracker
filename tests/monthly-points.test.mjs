import { importServer } from './helpers/env.mjs';
import { installClock } from './helpers/clock.mjs';
import { DRAFT, serveFpl } from './helpers/server-upstream.mjs';
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

const { LeagueDataProcessor } = await importServer('data-processor.js');
const { FPLDraftClient } = await importServer('api-client.js');
const { cache } = await importServer('cache.js');

// The Cash table is settled from these monthly ranks, so the table has to be
// either right or absent.

const MANAGERS = [
  { entry_id: 101, entry_name: 'Alpha', player_first_name: 'Ana', player_last_name: 'One' },
  { entry_id: 102, entry_name: 'Bravo', player_first_name: 'Boris', player_last_name: 'Two' },
  { entry_id: 103, entry_name: 'Charlie', player_first_name: 'Ceca', player_last_name: 'Three' }
];

// Gameweeks 1 to 3 fall in September, 4 and 5 in October
const GW_DATES = Object.fromEntries(
  [1, 2, 3, 4, 5].map((gw) => [
    gw,
    gw <= 3 ? { month: 'September', monthNum: 9, year: 2026 } : { month: 'October', monthNum: 10, year: 2026 }
  ])
);

function processorFor({ points, currentGw = 5, finished = true, down = new Set() }) {
  return new LeagueDataProcessor({
    getLeagueDetails: async () => ({ league_entries: MANAGERS }),
    getGameweekDates: async () => GW_DATES,
    getGameweekState: async () => ({ current_gw: currentGw, finished }),
    getEntryHistory: async (entryId) => {
      if (down.has(entryId)) throw new Error('timeout');
      return { history: points[entryId].map((p, i) => ({ event: i + 1, points: p })) };
    }
  });
}

const ranks = (month) => month.entries.map((e) => [e.entry_id, e.total_points, e.rank]);

describe('monthly points', () => {
  const points = { 101: [50, 40, 30, 20, 60], 102: [45, 45, 45, 70, 20], 103: [10, 10, 10, 30, 30] };

  test('months are ranked by the points scored in them', async () => {
    const [september, october] = await processorFor({ points }).getMonthlyPoints(1);
    assert.equal(september.month_key, '2026-09');
    assert.deepEqual(ranks(september), [[102, 135, 1], [101, 120, 2], [103, 30, 3]]);
    assert.deepEqual(ranks(october), [[102, 90, 1], [101, 80, 2], [103, 60, 3]]);
    assert.equal(september.winner.entry_id, 102);
    assert.deepEqual([september.total_gws, september.played_gws], [3, 3]);
    assert.deepEqual([october.total_gws, october.played_gws], [2, 2]);
  });

  test('a gameweek still being played does not complete its month', async () => {
    const [, october] = await processorFor({ points, currentGw: 5, finished: false }).getMonthlyPoints(1);
    assert.deepEqual([october.total_gws, october.played_gws], [2, 1]);
  });

  test('a tie goes to the better last gameweek of the month, then the one before', async () => {
    const level = { 101: [0, 0, 0, 40, 30], 102: [0, 0, 0, 30, 40], 103: [0, 0, 0, 35, 35] };
    const [, october] = await processorFor({ points: level }).getMonthlyPoints(1);
    assert.deepEqual(ranks(october), [[102, 70, 1], [103, 70, 2], [101, 70, 3]]);

    const sameLastWeek = { 101: [0, 0, 0, 30, 40], 102: [0, 0, 0, 30, 40], 103: [0, 0, 0, 0, 0] };
    const [september] = await processorFor({ points: { ...sameLastWeek, 101: [10, 5, 20, 30, 40], 102: [5, 20, 10, 30, 40] } }).getMonthlyPoints(1);
    // Both have 35 in September and 20 vs 10 in its last gameweek
    assert.deepEqual(ranks(september).slice(0, 2), [[101, 35, 1], [102, 35, 2]]);
  });

  test('level in the last gameweek too, the gameweek before it decides', async () => {
    // September: both 60 and both 20 in gameweek 3, then 30 against 10 in
    // gameweek 2. The winner is listed second, so an unsorted tie would fail.
    const level = { 101: [30, 10, 20, 0, 0], 102: [10, 30, 20, 0, 0], 103: [0, 0, 0, 0, 0] };
    const [september] = await processorFor({ points: level }).getMonthlyPoints(1);
    assert.deepEqual(ranks(september).slice(0, 2), [[102, 60, 1], [101, 60, 2]]);
  });
});

describe('a manager whose points cannot be loaded', () => {
  const points = { 101: [50, 40, 30, 20, 60], 102: [45, 45, 45, 70, 20], 103: [10, 10, 10, 30, 30] };

  test('no table is returned, so nobody is promoted into a paying place', async () => {
    // Without the refusal, Bravo (the real September winner) would vanish
    // and Alpha would be shown as the winner of a completed month
    const processor = processorFor({ points, down: new Set([102]) });
    await assert.rejects(processor.getMonthlyPoints(1), /every manager's points/);
  });

  test('the same call works again once FPL answers', async () => {
    const down = new Set([102]);
    const processor = processorFor({ points, down });
    await assert.rejects(processor.getMonthlyPoints(1));
    down.clear();
    const [september] = await processor.getMonthlyPoints(1);
    assert.equal(september.winner.entry_id, 102);
    assert.equal(september.entries.length, 3);
  });
});

// The real client and cache, which keep the gameweek, its status and each
// history for different times. December holds gameweeks 17 to 19; its cash and
// the half-season pot are settled once all three are finalized.
describe('around a deadline and a finalization', () => {
  const GAME = `${DRAFT}/game`;
  const historyUrl = (id) => `${DRAFT}/entry/${id}/history`;
  // Alpha leads before gameweek 19, in which Charlie overtakes everybody
  const BEFORE = { 101: [50, 40], 102: [30, 30], 103: [20, 20] };
  const LAST_WEEK = { 101: 10, 102: 20, 103: 90 };

  function december(t) {
    cache.flush();
    const clock = installClock(t, '2026-12-26T10:59:50Z');
    const deadlines = { 17: '2026-12-12', 18: '2026-12-19', 19: '2026-12-26', 20: '2027-01-02' };
    const upstream = serveFpl(t, {
      [`${DRAFT}/league/1/details`]: { league_entries: MANAGERS },
      [`${DRAFT}/bootstrap-static`]: {
        events: { data: Object.entries(deadlines).map(([id, day]) => ({ id: Number(id), deadline_time: `${day}T11:00:00Z` })) }
      }
    });
    const world = {
      clock,
      upstream,
      /** What FPL says from now on; `lastWeek` are the points of gameweek 19. */
      fpl(current_event, current_event_finished, lastWeek) {
        upstream.answers[GAME] = { current_event, current_event_finished };
        for (const id of [101, 102, 103]) {
          const points = [...BEFORE[id], ...(lastWeek ? [lastWeek[id]] : [])];
          upstream.answers[historyUrl(id)] = { history: points.map((p, i) => ({ event: 17 + i, points: p })) };
        }
      },
      client: new FPLDraftClient(),
      month: async () => (await world.processor.getMonthlyPoints(1))[0]
    };
    world.processor = new LeagueDataProcessor(world.client);
    return world;
  }
  const NOTHING_YET = { 101: 0, 102: 0, 103: 0 };
  const played = (month) => [month.played_gws, month.total_gws];

  test('a gameweek does not count as played right after its deadline', async (t) => {
    const { clock, fpl, client, month } = december(t);
    fpl(18, true);
    // Seconds before the deadline somebody looks at the page
    await client.getGameStatus();
    clock.advance({ seconds: 15 });
    fpl(19, false, NOTHING_YET);
    assert.deepEqual(played(await month()), [2, 3], 'the status is still the old one');
    clock.advance({ seconds: 20 });
    assert.deepEqual(played(await month()), [2, 3], 'and when it is the new one');
  });

  test('a finalized gameweek stays played after the next deadline', async (t) => {
    const { clock, fpl, client, month } = december(t);
    fpl(19, true, LAST_WEEK);
    await client.getCurrentGameweek();
    assert.deepEqual(played(await month()), [3, 3]);
    clock.set('2027-01-02T10:59:50Z');
    await client.getCurrentGameweek();
    clock.advance({ seconds: 15 });
    fpl(20, false, LAST_WEEK);
    for (let i = 0; i < 4; i++) {
      const now = await month();
      assert.deepEqual(played(now), [3, 3]);
      assert.equal(now.winner.entry_id, 103);
      clock.advance({ seconds: 20 });
    }
  });

  test('histories from before and after the finalization are never ranked together', async (t) => {
    const { clock, fpl, upstream, month } = december(t);
    fpl(19, false, NOTHING_YET);
    upstream.down.add(historyUrl(103));
    await assert.rejects(month());

    // FPL finalizes the gameweek; two histories were loaded before that
    fpl(19, true, LAST_WEEK);
    upstream.down.clear();
    clock.advance({ minutes: 5 });
    const december19 = await month();
    assert.deepEqual(played(december19), [3, 3]);
    assert.deepEqual(ranks(december19), [[103, 130, 1], [101, 100, 2], [102, 80, 3]]);
  });

  test('nor are they settled when the finalization happens while loading', async (t) => {
    const { clock, fpl, upstream, month } = december(t);
    fpl(19, false, NOTHING_YET);
    const old = upstream.answers[historyUrl(101)];
    upstream.answers[historyUrl(101)] = () => {
      fpl(19, true, LAST_WEEK);
      // Long enough for the next look at the status to be a new one
      clock.advance({ minutes: 1 });
      return old;
    };
    assert.deepEqual(played(await month()), [2, 3]);
  });

  test('while /game fails nothing is settled ahead and nothing is taken back', async (t) => {
    const { clock, fpl, upstream, month } = december(t);
    fpl(19, false, NOTHING_YET);
    await month();
    upstream.down.add(GAME);
    fpl(19, true, LAST_WEEK);
    clock.advance({ hours: 2 });
    assert.deepEqual(played(await month()), [2, 3], 'FPL has not told us');
    upstream.down.clear();
    clock.advance({ minutes: 1 });
    assert.deepEqual(played(await month()), [3, 3]);
    upstream.down.add(GAME);
    clock.advance({ hours: 2 });
    assert.deepEqual(played(await month()), [3, 3]);
  });

  // Every 5 minutes at most, so that a table ranked too early corrects itself
  test('histories are asked for again after 5 minutes, not on every call', async (t) => {
    const { clock, fpl, upstream, month } = december(t);
    fpl(19, true, LAST_WEEK);
    for (let i = 0; i < 10; i++) {
      await month();
      clock.advance({ minutes: 1 });
    }
    assert.equal(upstream.count(historyUrl(101)), 2);
  });

  test('the records of the season wait for the finalization as well', async (t) => {
    const { clock, fpl, processor } = december(t);
    // The story counts gameweeks from 1; the earlier ones have no rows here
    fpl(19, false, { 101: 0, 102: 5, 103: 90 });
    const open = await processor.getSeasonStory(1);
    assert.deepEqual([open.series[2].cumulative.at(-1), open.records.highest_gw.points, open.records.lowest_gw.points], [130, 50, 20]);
    fpl(19, true, { 101: 0, 102: 5, 103: 90 });
    clock.advance({ minutes: 1 });
    const { records } = await processor.getSeasonStory(1);
    assert.deepEqual([records.highest_gw.points, records.lowest_gw.points], [90, 0]);
  });
});
