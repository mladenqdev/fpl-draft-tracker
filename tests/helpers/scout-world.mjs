/**
 * A three manager league around server/scout-team.js. Every player is the only
 * one of his club (club id = player id) with one fixture a gameweek, so a test
 * can finish, postpone or double one player's match without touching others.
 */
import { LEAGUE_ID, SCOUT_STORE, importServer } from './env.mjs';
import './network.mjs';
import { installClock } from './clock.mjs';
import fs from 'node:fs';

const { createScoutTeam } = await importServer('scout-team.js');
const { LeagueDataProcessor } = await importServer('data-processor.js');

export const MANAGERS = [2001, 2002, 2003];

const DAY_MS = 24 * 60 * 60 * 1000;
export const deadlineOf = (gw) => new Date(Date.UTC(2026, 7, 14, 17, 30) + gw * 7 * DAY_MS).toISOString();

/** GKP 1-2, DEF 11-15, MID 21-25, FWD 31-33. The best XI is 3-4-3. */
export const FREE_XP = {
  1: 5, 2: 3,
  11: 6, 12: 5.5, 13: 5, 14: 2, 15: 1,
  21: 8, 22: 7, 23: 6, 24: 5.2, 25: 2.5,
  31: 7, 32: 6, 33: 4
};
export const FREE_XI = [1, 11, 12, 13, 21, 22, 23, 24, 31, 32, 33];
export const FREE_BENCH = [2, 25, 14, 15];

const typeOf = (id) => (id < 10 ? 1 : Math.floor(id / 10) + 1);

export function createScoutWorld(t, { gw = 17, freeAgents = FREE_XP } = {}) {
  fs.rmSync(SCOUT_STORE, { force: true });
  const clock = installClock(t, new Date(Date.parse(deadlineOf(gw)) - DAY_MS).toISOString());

  const world = {
    clock,
    game: { current_event: gw - 1, current_event_finished: true, next_event: gw },
    players: {},
    xp: {},
    ownerOf: {},
    lockedIds: new Set(),
    fixtures: [],
    live: {},
    liveDown: false,
    histories: Object.fromEntries(MANAGERS.map((id) => [id, []])),
    historyDown: new Set(),
    addPlayer,
    freeze,
    startGameweek,
    store: () => (fs.existsSync(SCOUT_STORE) ? JSON.parse(fs.readFileSync(SCOUT_STORE, 'utf8'))[LEAGUE_ID] : {})
  };

  function addPlayer(id, { type = typeOf(id), xp, owner = null, totalPoints = 0, status = 'a' }) {
    world.players[id] = {
      id, code: 1000 + id, web_name: `P${id}`, element_type: type, team: id, total_points: totalPoints, status, news: ''
    };
    if (xp != null) world.xp[1000 + id] = xp;
    if (owner) world.ownerOf[id] = owner;
  }
  for (const [id, xp] of Object.entries(freeAgents)) addPlayer(Number(id), { xp });

  const client = {
    getGameStatus: async () => world.game,
    getBootstrapStatic: async () => ({
      events: { data: Array.from({ length: 38 }, (_, i) => ({ id: i + 1, deadline_time: deadlineOf(i + 1) })) }
    }),
    getPlayersMap: async () => world.players,
    getTeamsMap: async () =>
      Object.fromEntries(Object.keys(world.players).map((id) => [id, { short_name: `T${id}` }])),
    getElementStatus: async () => ({
      element_status: Object.values(world.players).map(({ id }) => {
        const owner = world.ownerOf[id] ?? null;
        return { element: id, owner, status: owner ? 'o' : world.lockedIds.has(id) ? 'w' : 'a' };
      })
    }),
    getLeagueDetails: async () => ({
      league_entries: MANAGERS.map((entry_id, i) => ({
        entry_id, entry_name: `Team ${i + 1}`, player_first_name: 'Manager', player_last_name: String(i + 1)
      }))
    }),
    getEpNextByCode: async () => world.xp,
    getFixtures: async () => world.fixtures,
    getEventLive: async (event) => {
      if (world.liveDown) throw new Error('live data down');
      return world.live[event];
    },
    getEntryHistory: async (entryId) => {
      if (world.historyDown.has(entryId)) throw new Error('history down');
      return { history: world.histories[entryId] };
    }
  };

  const scout = createScoutTeam({ client, processor: new LeagueDataProcessor(client) });
  world.view = () => scout.getView(LEAGUE_ID);
  world.saveSnapshot = () => scout.saveSnapshot(LEAGUE_ID);

  /** Saves the current squad a day before the deadline of `gameweek`. */
  async function freeze(gameweek) {
    world.game = { current_event: gameweek - 1, current_event_finished: true, next_event: gameweek };
    clock.set(new Date(Date.parse(deadlineOf(gameweek)) - DAY_MS).toISOString());
    const { saved } = await world.saveSnapshot();
    if (!saved) throw new Error(`the squad for gameweek ${gameweek} was not saved`);
  }

  /**
   * The deadline of `gameweek` passes. Everybody plays 90 minutes for 2
   * points except where `played` says otherwise ({ id: { minutes, points } }).
   * `managers` are the managers' points in entry order.
   */
  function startGameweek(gameweek, { played = {}, unfinished = [], blank = [], managers = [], finished = false } = {}) {
    clock.set(new Date(Date.parse(deadlineOf(gameweek)) + DAY_MS).toISOString());
    world.game = { current_event: gameweek, current_event_finished: finished, next_event: gameweek + 1 };
    const ids = Object.keys(world.players).map(Number);
    world.fixtures.push(
      ...ids
        .filter((id) => !blank.includes(id))
        .map((id) => ({
          event: gameweek,
          team_h: id,
          team_a: 500 + id,
          kickoff_time: deadlineOf(gameweek),
          finished: false,
          finished_provisional: !unfinished.includes(id)
        }))
    );
    world.live[gameweek] = {
      elements: Object.fromEntries(
        ids.map((id) => {
          const { minutes, points } = { minutes: 90, points: 2, ...played[id] };
          return [id, { stats: { minutes, total_points: points } }];
        })
      )
    };
    managers.forEach((points, i) => {
      if (points != null) world.histories[MANAGERS[i]].push({ event: gameweek, points });
    });
  }

  return world;
}
