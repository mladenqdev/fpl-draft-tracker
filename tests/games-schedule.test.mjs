import { importServer } from './helpers/env.mjs';
import './helpers/network.mjs';
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

const { LeagueDataProcessor } = await importServer('data-processor.js');

const DEADLINES = { 16: '2026-12-19T11:00:00Z', 17: '2026-12-26T11:00:00Z', 18: '2026-12-29T18:00:00Z', 19: '2027-01-02T11:00:00Z' };
const WAIVERS = { 16: '2026-12-18T11:00:00Z', 17: '2026-12-25T11:00:00Z', 18: '2026-12-28T18:00:00Z', 19: '2027-01-01T11:00:00Z' };

const game = (id, event, kickoff_time, fields = {}) => ({
  id, event, kickoff_time, team_h: 1, team_a: 2, team_h_score: null, team_a_score: null, ...fields
});

function processorFor({ currentGw = 17, nextGw = 18, draftDown = false } = {}) {
  return new LeagueDataProcessor({
    getFplBootstrap: async () => ({
      events: Object.entries(DEADLINES).map(([id, deadline_time]) => ({
        id: Number(id), deadline_time, is_current: Number(id) === currentGw, is_next: Number(id) === nextGw
      })),
      teams: [{ id: 1, name: 'Arsenal', short_name: 'ARS' }, { id: 2, name: 'Chelsea', short_name: 'CHE' }]
    }),
    getFixtures: async () => [
      game(161, 16, '2026-12-19T15:00:00Z'),
      game(173, 17, '2026-12-27T15:00:00Z'),
      game(172, 17, '2026-12-26T17:30:00Z', { started: true }),
      game(171, 17, '2026-12-26T12:30:00Z', { team_h_score: 2, team_a_score: 1, started: true, finished: true }),
      game(174, 17, null),
      game(181, 18, '2026-12-29T19:30:00Z'),
      game(191, 19, '2027-01-02T15:00:00Z')
    ],
    getBootstrapStatic: async () => {
      if (draftDown) throw new Error('FPL is updating');
      return { events: { data: Object.entries(WAIVERS).map(([id, waivers_time]) => ({ id: Number(id), waivers_time })) } };
    }
  });
}

const deadlinesOf = (gw) => ({ gw_deadline: DEADLINES[gw], waivers_deadline: WAIVERS[gw], gw });
const fixtureIds = (result) => result.schedule.flatMap((day) => day.fixtures.map((f) => f.id));

describe('deadlines belong to the gameweek being looked at', () => {
  test('the current gameweek by default', async () => {
    const result = await processorFor().getGamesSchedule();
    assert.equal(result.current_gw, 17);
    assert.equal(result.selected_gw, 17);
    assert.deepEqual(result.deadlines, deadlinesOf(17));
  });

  for (const [name, gw, fixtures] of [['a past', 16, [161]], ['the next', 18, [181]], ['a later', 19, [191]]]) {
    test(`${name} gameweek`, async () => {
      const result = await processorFor().getGamesSchedule(gw);
      assert.equal(result.current_gw, 17);
      assert.equal(result.selected_gw, gw);
      assert.deepEqual(result.deadlines, deadlinesOf(gw));
      assert.deepEqual(fixtureIds(result), fixtures);
    });
  }

  test('before the season starts, the first upcoming gameweek', async () => {
    const result = await processorFor({ currentGw: null, nextGw: 16 }).getGamesSchedule();
    assert.equal(result.current_gw, 0);
    assert.deepEqual(result.deadlines, deadlinesOf(16));
  });

  test('a gameweek FPL does not list has no deadlines', async () => {
    const result = await processorFor().getGamesSchedule(30);
    assert.deepEqual(result.deadlines, { gw_deadline: null, waivers_deadline: null, gw: 30 });
    assert.deepEqual(result.schedule, []);
  });

  test('without the Draft API only the waivers time is missing', async () => {
    const result = await processorFor({ draftDown: true }).getGamesSchedule(18);
    assert.deepEqual(result.deadlines, { ...deadlinesOf(18), waivers_deadline: null });
    assert.deepEqual(fixtureIds(result), [181]);
  });
});

test('fixtures are grouped by day in kickoff order, undated ones last', async () => {
  const { schedule } = await processorFor().getGamesSchedule(17);
  assert.deepEqual(schedule.map((day) => [day.date, day.fixtures.map((f) => f.id)]), [
    ['2026-12-26', [171, 172]],
    ['2026-12-27', [173]],
    ['TBD', [174]]
  ]);
  const [first] = schedule[0].fixtures;
  assert.equal(first.home_team_short, 'ARS');
  assert.equal(first.away_team, 'Chelsea');
  assert.deepEqual([first.home_score, first.away_score, first.finished], [2, 1, true]);
});
