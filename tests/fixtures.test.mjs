import { importServer } from './helpers/env.mjs';
import './helpers/network.mjs';
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

const { LeagueDataProcessor } = await importServer('data-processor.js');

const TEAMS = {
  1: { id: 1, name: 'Arsenal', short_name: 'ARS' },
  2: { id: 2, name: 'Chelsea', short_name: 'CHE' },
  3: { id: 3, name: 'Everton', short_name: 'EVE' }
};
const match = (event, team_h, team_a, team_h_difficulty, team_a_difficulty) =>
  ({ event, team_h, team_a, team_h_difficulty, team_a_difficulty });

const difficultyOf = (fixtures, { currentGw = 5, numGws } = {}) =>
  new LeagueDataProcessor({
    getCurrentGameweek: async () => currentGw,
    getTeamsMap: async () => TEAMS,
    getFixtures: async () => fixtures
  }).getFixtureDifficulty(numGws);

describe('fixture difficulty', () => {
  test('each club sees the opponent, the venue and its own difficulty', async () => {
    const { teams } = await difficultyOf([match(6, 1, 2, 4, 5)]);
    const of = (short) => teams.find((t) => t.team_short === short);
    assert.deepEqual(of('ARS').fixtures, [{ gw: 6, opponent: 'CHE', opponent_full: 'Chelsea', is_home: true, difficulty: 4 }]);
    assert.deepEqual(of('CHE').fixtures, [{ gw: 6, opponent: 'ARS', opponent_full: 'Arsenal', is_home: false, difficulty: 5 }]);
    assert.deepEqual([of('ARS').team_id, of('ARS').team_name], [1, 'Arsenal']);
  });

  test('covers the gameweeks after the current one, three by default', async () => {
    const fixtures = [4, 5, 6, 7, 8, 9].map((gw) => match(gw, 1, 2, 3, 3));
    const byDefault = await difficultyOf(fixtures);
    assert.deepEqual([byDefault.current_gw, byDefault.upcoming_gws], [5, [6, 7, 8]]);
    assert.deepEqual(byDefault.teams[0].fixtures.map((f) => f.gw), [6, 7, 8]);
    assert.deepEqual((await difficultyOf(fixtures, { numGws: 1 })).upcoming_gws, [6]);
  });

  test('the easiest run ranks first, by an average with two decimals', async () => {
    const { teams } = await difficultyOf([match(8, 1, 3, 2, 5), match(6, 2, 1, 1, 3), match(7, 1, 2, 3, 2)]);
    assert.deepEqual(teams.map((t) => [t.rank, t.team_short, t.avg_difficulty]), [[1, 'CHE', 1.5], [2, 'ARS', 2.67], [3, 'EVE', 5]]);
    assert.deepEqual(teams[1].fixtures.map((f) => f.gw), [6, 7, 8]);
  });

  test('both matches of a double gameweek count, no match at all is average', async () => {
    const { teams } = await difficultyOf([match(6, 1, 2, 5, 1), match(6, 2, 1, 1, 4)]);
    const of = (short) => teams.find((t) => t.team_short === short);
    assert.equal(of('ARS').avg_difficulty, 4.5);
    assert.deepEqual([of('EVE').fixtures, of('EVE').avg_difficulty], [[], 3]);
  });

  test('missing difficulties and unknown clubs do not break the table', async () => {
    const { teams } = await difficultyOf([match(6, 1, 99), match(7, 99, 1)]);
    const { fixtures, avg_difficulty } = teams.find((t) => t.team_short === 'ARS');
    assert.equal(teams.length, 3);
    assert.equal(avg_difficulty, 3);
    assert.deepEqual(fixtures.map((f) => [f.opponent, f.opponent_full, f.is_home]), [['???', 'Unknown', true], ['???', 'Unknown', false]]);
  });

  test('the season ends with gameweek 38', async () => {
    assert.deepEqual((await difficultyOf([], { currentGw: 36 })).upcoming_gws, [37, 38]);
    assert.deepEqual((await difficultyOf([], { currentGw: 38 })).upcoming_gws, []);
  });
});

describe('statistics of one match', () => {
  const statsOf = (fixture) =>
    new LeagueDataProcessor({
      getFixtureStats: async () => fixture,
      getFplPlayersMap: async () => ({ 10: { web_name: 'Ten' }, 20: { web_name: 'Twenty' } }),
      getTeamsMap: async () => TEAMS
    }).getFixtureStats(7);

  test('score, status and every kind of statistic by side', async () => {
    const stats = await statsOf({
      id: 7, team_h: 1, team_a: 2, team_h_score: 2, team_a_score: 0, started: true, finished: false,
      finished_provisional: true, minutes: 90,
      stats: [
        { identifier: 'goals_scored', h: [{ element: 10, value: 2 }], a: [] },
        { identifier: 'bps', h: [{ element: 10, value: 50 }], a: [{ element: 20, value: 12 }, { element: 30, value: 8 }] }
      ]
    });
    const { stats: numbers, ...match } = stats;
    assert.deepEqual(match, {
      id: 7, home_team: 'Arsenal', home_team_short: 'ARS', home_team_id: 1, away_team: 'Chelsea', away_team_short: 'CHE',
      away_team_id: 2, home_score: 2, away_score: 0, started: true, finished: false, finished_provisional: true, minutes: 90
    });
    assert.deepEqual(numbers.goals_scored, { home: [{ player_id: 10, player_name: 'Ten', value: 2 }], away: [] });
    assert.deepEqual(numbers.bps.away, [
      { player_id: 20, player_name: 'Twenty', value: 12 }, { player_id: 30, player_name: 'Player 30', value: 8 }
    ]);
    assert.deepEqual(numbers.saves, { home: [], away: [] });
  });

  test('each of the eleven kinds is passed on under its own name', async () => {
    const kinds = [
      'goals_scored', 'assists', 'own_goals', 'penalties_saved', 'penalties_missed', 'yellow_cards', 'red_cards',
      'saves', 'bonus', 'bps', 'defensive_contribution'
    ];
    const { stats } = await statsOf({
      id: 7, team_h: 1, team_a: 2, stats: kinds.map((identifier, value) => ({ identifier, h: [{ element: 10, value }] }))
    });
    assert.deepEqual(Object.entries(stats).map(([kind, { home, away }]) => [kind, home[0].value, away.length]), kinds.map((k, i) => [k, i, 0]));
  });

  test('a match that has not started has empty statistics', async () => {
    const stats = await statsOf({ id: 7, team_h: 1, team_a: 99, team_h_score: null, team_a_score: null });
    assert.deepEqual([stats.started, stats.finished, stats.finished_provisional, stats.minutes, stats.home_score], [false, false, false, 0, null]);
    assert.deepEqual([stats.away_team, stats.away_team_short], ['Unknown', 'UNK']);
    assert.equal(Object.keys(stats.stats).length, 11);
    assert.ok(Object.values(stats.stats).every(({ home, away }) => home.length === 0 && away.length === 0));
  });

  test('an unknown match is null', async () => {
    assert.equal(await statsOf(null), null);
  });
});
