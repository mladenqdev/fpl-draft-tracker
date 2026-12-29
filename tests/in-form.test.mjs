import { importServer } from './helpers/env.mjs';
import './helpers/network.mjs';
import { GAMEWEEKS, eventLive, pointsOf, sweep } from './helpers/server-golden.mjs';
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

const { LeagueDataProcessor } = await importServer('data-processor.js');

const PLAYERS = {
  1: { code: 5001, web_name: 'One', first_name: 'First', second_name: 'One', team: 1, element_type: 1 },
  2: { code: 5002, web_name: 'Two', first_name: 'First', second_name: 'Two', team: 2, element_type: 4 }
};

// points: { player: [per gameweek] }
function processorFor(points, { currentGw, down = [], shape = (x) => x } = {}) {
  return new LeagueDataProcessor({
    getCurrentGameweek: async () => currentGw ?? Object.values(points)[0].length,
    getPlayersMap: async () => PLAYERS,
    getTeamsMap: async () => ({ 1: { short_name: 'ARS' }, 2: { short_name: 'CHE' } }),
    getEventLive: async (gw) => {
      if (down.includes(gw)) throw new Error('timeout');
      const elements = Object.entries(points).map(([id, list]) => [id, { stats: { total_points: list[gw - 1] } }]);
      return { elements: shape(Object.fromEntries(elements)) };
    }
  });
}

describe('players in form', () => {
  test('the last gameweeks are added up, best first', async () => {
    const result = await processorFor({ 1: [99, 1, 2, 3], 2: [0, 5, 5, 5] }).getInFormPlayers(3, 10);
    assert.equal(result.current_gw, 4);
    assert.deepEqual(result.gw_range, [2, 3, 4]);
    assert.deepEqual(result.players, [
      {
        player_id: 2, code: 5002, name: 'Two', full_name: 'First Two', team: 'CHE', position: 'FWD', total_points: 15, rank: 1,
        gameweeks: [{ gw: 2, points: 5 }, { gw: 3, points: 5 }, { gw: 4, points: 5 }]
      },
      {
        player_id: 1, code: 5001, name: 'One', full_name: 'First One', team: 'ARS', position: 'GK', total_points: 6, rank: 2,
        gameweeks: [{ gw: 2, points: 1 }, { gw: 3, points: 2 }, { gw: 4, points: 3 }]
      }
    ]);
  });

  test('five gameweeks and ten players unless asked otherwise', async () => {
    const points = Object.fromEntries(Array.from({ length: 12 }, (_, i) => [i + 1, Array(7).fill(i)]));
    const result = await processorFor(points).getInFormPlayers();
    assert.deepEqual(result.gw_range, [3, 4, 5, 6, 7]);
    assert.deepEqual(result.players.map((p) => p.player_id), [12, 11, 10, 9, 8, 7, 6, 5, 4, 3]);
  });

  test('early in the season only the gameweeks there are', async () => {
    assert.deepEqual((await processorFor({ 1: [3, 4] }).getInFormPlayers(5)).gw_range, [1, 2]);
    const preseason = await processorFor({ 1: [] }).getInFormPlayers(5);
    assert.deepEqual([preseason.gw_range, preseason.players], [[], []]);
  });

  test('a player missing from the list is still named', async () => {
    const { players: [player] } = await processorFor({ 9: [4] }).getInFormPlayers();
    assert.deepEqual([player.name, player.code, player.team, player.position], ['Player 9', null, '', '']);
  });

  test('a gameweek that fails to load does not take the list down', async () => {
    const { players } = await processorFor({ 1: [1, 50, 1], 2: [5, 0, 5] }, { down: [2] }).getInFormPlayers();
    assert.deepEqual(players.map((p) => [p.player_id, p.total_points]), [[2, 10], [1, 2]]);
  });

  test('live points sent as a list belong to the right players', async () => {
    const shape = (elements) => Object.entries(elements).map(([id, value]) => ({ id: Number(id), ...value }));
    const { players } = await processorFor({ 1: [3], 2: [8] }, { shape }).getInFormPlayers();
    assert.deepEqual(players.map((p) => [p.player_id, p.total_points]), [[2, 8], [1, 3]]);
  });

  test('2025/26: the season totals of the top players', async () => {
    const { players } = await new LeagueDataProcessor({
      getCurrentGameweek: async () => 38, getPlayersMap: async () => ({}), getTeamsMap: async () => ({}),
      getEventLive: async (gw) => eventLive(gw)
    }).getInFormPlayers(38, 5);
    const totals = Object.keys(sweep.live[38])
      .map((id) => GAMEWEEKS.reduce((sum, gw) => sum + pointsOf(id, gw), 0))
      .sort((a, b) => b - a);
    assert.deepEqual(players.map((p) => p.total_points), totals.slice(0, 5));
  });
});
