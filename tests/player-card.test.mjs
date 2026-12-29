import { importServer } from './helpers/env.mjs';
import './helpers/network.mjs';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, test } from 'node:test';

const { LeagueDataProcessor } = await importServer('data-processor.js');

const TEAMS = {
  1: { id: 1, name: 'Arsenal', short_name: 'ARS' },
  2: { id: 2, name: 'Chelsea', short_name: 'CHE' },
  3: { id: 3, name: 'Everton', short_name: 'EVE' }
};

function match(event, fields = {}) {
  return {
    id: event * 100, event, detail: `CHE (H) ${event}-0`, minutes: 90, starts: 1,
    goals_scored: 0, assists: 0, clean_sheets: 0, saves: 0, bonus: 0, total_points: 2,
    // FPL sends expected numbers as text
    expected_goals: '0.00', expected_assists: '0.00',
    expected_goal_involvements: '0.00', expected_goals_conceded: '0.00',
    defensive_contribution: 0,
    ...fields
  };
}
const unused = (event) => match(event, { minutes: 0, starts: 0, total_points: 0 });

function fixture(event, kickoff_time, fields = {}) {
  return { event, kickoff_time, opponent: 2, is_home: true, difficulty: 3, started: false, finished: false, ...fields };
}

function processorFor({ type = 3, history = [], fixtures = [], player = {}, teams = TEAMS, getEpNextByCode } = {}) {
  const info = { id: 7, code: 7007, web_name: 'Seven', first_name: 'Test', second_name: 'Seven', element_type: type, team: 1, ...player };
  return new LeagueDataProcessor({
    getPlayersMap: async () => ({ [info.id]: info }),
    getTeamsMap: async () => teams,
    getElementSummary: async (id) => {
      assert.equal(id, info.id, 'the match log is asked for by Draft element id');
      return { history, fixtures };
    },
    getEpNextByCode: getEpNextByCode ?? (async () => ({ 7007: 4.5, 7: 99 }))
  });
}
const cardFor = (setup) => processorFor(setup).getPlayerCard(7);

describe('season numbers', () => {
  const history = [
    match(1, { minutes: 90, expected_goals: '0.50', saves: 3, total_points: 6, defensive_contribution: 12 }),
    unused(2),
    match(3, { minutes: 30, starts: 0, expected_goals: '0.25', total_points: 1, defensive_contribution: 3 }),
    match(4, { minutes: 60, expected_goals: '0.10', saves: 1, total_points: 3, defensive_contribution: 11 })
  ];

  test('appearances are matches with minutes, team games are all of them', async () => {
    const { season } = await cardFor({ history });
    assert.equal(season.team_games, 4);
    assert.equal(season.appearances, 3);
    assert.equal(season.starts, 2);
    assert.equal(season.minutes, 180);
    assert.equal(season.minutes_per_game, 60);
    assert.equal(season.points, 10);
  });

  test('per game divides by appearances, per 90 by minutes', async () => {
    const { season } = await cardFor({ history });
    assert.equal(season.xg, 0.85);
    assert.equal(season.per_game.xg, 0.28);
    assert.equal(season.per_90.xg, 0.43);
    assert.equal(season.per_game.points, 3.33);
    assert.equal(season.per_90.points, 5);
    assert.equal(season.per_game.saves, 1.33);
    assert.equal(season.per_90.saves, 2);
  });

  test('a player who has not played has zeros, not NaN', async () => {
    const { season } = await cardFor({ history: [unused(1), unused(2)] });
    assert.equal(season.team_games, 2);
    assert.equal(season.appearances, 0);
    assert.equal(season.minutes_per_game, 0);
    for (const rates of [season.per_game, season.per_90]) {
      assert.deepEqual(new Set(Object.values(rates)), new Set([0]));
    }
  });

  test('a player with no match log at all still has a card', async () => {
    const card = await cardFor();
    assert.equal(card.season.team_games, 0);
    assert.deepEqual(card.recent, []);
    assert.deepEqual(card.fixtures, []);
  });

  for (const [position, type, target, hits] of [
    ['GK', 1, null, null],
    ['DEF', 2, 10, 2],
    ['MID', 3, 12, 1],
    ['FWD', 4, 12, 1]
  ]) {
    test(`defensive contributions for a ${position}: target ${target}`, async () => {
      const contributions = [9, 10, 12].map((value, i) => match(i + 1, { defensive_contribution: value }));
      const card = await cardFor({ type, history: contributions });
      assert.equal(card.position, position);
      assert.equal(card.season.defcon, 31);
      assert.equal(card.season.defcon_target, target);
      assert.equal(card.season.defcon_hits, hits);
    });
  }
});

describe('fixtures and recent matches', () => {
  test('the next five unplayed fixtures in kickoff order', async () => {
    const { fixtures } = await cardFor({
      fixtures: [
        fixture(12, '2026-11-28T15:00:00Z'),
        fixture(10, '2026-11-07T15:00:00Z', { opponent: 3, is_home: false, difficulty: 4 }),
        fixture(9, '2026-10-31T15:00:00Z', { started: true }),
        fixture(8, '2026-10-24T15:00:00Z', { finished: true }),
        fixture(null, null),
        fixture(10, '2026-11-04T19:30:00Z'),
        fixture(13, '2026-12-05T15:00:00Z'),
        fixture(11, '2026-11-21T15:00:00Z', { opponent: 44, difficulty: null }),
        fixture(14, '2026-12-12T15:00:00Z')
      ]
    });
    assert.deepEqual(fixtures, [
      { event: 10, opponent: 'CHE', is_home: true, difficulty: 3 },
      { event: 10, opponent: 'EVE', is_home: false, difficulty: 4 },
      { event: 11, opponent: '???', is_home: true, difficulty: 3 },
      { event: 12, opponent: 'CHE', is_home: true, difficulty: 3 },
      { event: 13, opponent: 'CHE', is_home: true, difficulty: 3 }
    ]);
  });

  test('the last five matches, newest first, unused ones included', async () => {
    const { recent } = await cardFor({
      history: [match(6), match(2), match(5, { goals_scored: 1, assists: 2, total_points: 11 }), unused(4), match(3), match(1)]
    });
    assert.deepEqual(recent.map((m) => m.event), [6, 5, 4, 3, 2]);
    assert.deepEqual(recent[1], { event: 5, detail: 'CHE (H) 5-0', minutes: 90, points: 11, goals: 1, assists: 2 });
    assert.equal(recent[2].minutes, 0);
  });

  test('two matches in one gameweek keep their order', async () => {
    const { recent } = await cardFor({ history: [match(3, { id: 9, detail: 'second' }), match(3, { id: 8, detail: 'first' })] });
    assert.deepEqual(recent.map((m) => m.detail), ['second', 'first']);
  });

  test('the cached match log is not reordered', async () => {
    const history = [match(2), match(1)];
    const fixtures = [fixture(5, '2026-09-20T15:00:00Z'), fixture(4, '2026-09-13T15:00:00Z')];
    await cardFor({ history, fixtures });
    assert.deepEqual(history.map((m) => m.event), [2, 1]);
    assert.deepEqual(fixtures.map((f) => f.event), [5, 4]);
  });
});

describe('identity and expected points', () => {
  test('expected points are matched by code, not by element id', async () => {
    assert.equal((await cardFor()).ep_next, 4.5);
  });

  test('expected points are null when the main game is down or does not know him', async () => {
    const down = async () => {
      throw new Error('fpl down');
    };
    assert.equal((await cardFor({ getEpNextByCode: down })).ep_next, null);
    assert.equal((await cardFor({ getEpNextByCode: async () => ({}) })).ep_next, null);
  });

  test('zero expected points stay zero', async () => {
    assert.equal((await cardFor({ getEpNextByCode: async () => ({ 7007: 0 }) })).ep_next, 0);
  });

  test('an unknown id or code gives null', async () => {
    const processor = processorFor();
    assert.equal(await processor.getPlayerCard(8), null);
    assert.equal(await processor.getPlayerCardByCode(7), null, 'an element id is not a code');
  });

  test('a code leads to the same card as the element id', async () => {
    const processor = processorFor({ history: [match(1)] });
    assert.deepEqual(await processor.getPlayerCardByCode(7007), await processor.getPlayerCard(7));
  });
});

test('a real match log adds up to the season totals FPL publishes', async () => {
  const recorded = JSON.parse(readFileSync(new URL('./fixtures/player-123.json', import.meta.url), 'utf8'));
  const { player, teams, summary } = recorded;
  const processor = new LeagueDataProcessor({
    getPlayersMap: async () => ({ [player.id]: player }),
    getTeamsMap: async () => Object.fromEntries(teams.map((team) => [team.id, team])),
    getElementSummary: async () => summary,
    getEpNextByCode: async () => ({})
  });
  const card = await processor.getPlayerCard(player.id);

  const { season } = card;
  assert.equal(season.minutes, player.minutes);
  assert.equal(season.starts, player.starts);
  assert.equal(season.goals, player.goals_scored);
  assert.equal(season.clean_sheets, player.clean_sheets);
  assert.equal(season.bonus, player.bonus);
  assert.equal(season.points, player.total_points);
  assert.equal(season.defcon, player.defensive_contribution);
  assert.equal(season.xg, Number(player.expected_goals));
  assert.equal(season.xa, Number(player.expected_assists));
  assert.equal(season.xgi, Number(player.expected_goal_involvements));
  assert.equal(season.xgc, Number(player.expected_goals_conceded));

  assert.equal(season.team_games, 17);
  assert.equal(season.appearances, 11);
  assert.equal(season.minutes_per_game, 46);
  assert.equal(season.per_90.xg, 0.83);
  assert.equal(season.per_game.points, 4.55);
  assert.equal(card.team, 'BHA');
  assert.deepEqual(card.fixtures.map((f) => f.opponent), ['TOT', 'MUN', 'BOU', 'BRE', 'MCI']);
  assert.deepEqual(card.recent.map((m) => m.event), [17, 16, 15, 14, 13]);
});
