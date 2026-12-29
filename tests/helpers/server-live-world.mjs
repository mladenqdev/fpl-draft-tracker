/**
 * One manager's live gameweek around getLiveTeam. Every player is the only one
 * of his club (club id = player id) and his club plays 500 + id at home, so a
 * test can change one player's match without touching the others.
 *
 * Element ids say the position: 1-2 GKP, 11-15 DEF, 21-25 MID, 31-33 FWD. The
 * main game's ids are the Draft ones plus 1000.
 *
 * Each opposing club has one player (id 500 + id) holding a confirmed bonus, so
 * nobody gets provisional bonus unless a test sets up a match for it.
 */
import { importServer } from './env.mjs';
import './network.mjs';

const { LeagueDataProcessor } = await importServer('data-processor.js');

export const GW = 17;
export const LEAGUE = 77;
export const ENTRY = 1001;
export const STARTING = [1, 11, 12, 13, 21, 22, 23, 24, 31, 32, 33];
export const BENCH = [2, 14, 25, 15];
export const SQUAD = [...STARTING, ...BENCH];

const STATES = {
  upcoming: { started: false, finished: false, finished_provisional: false },
  live: { started: true, finished: false, finished_provisional: false },
  // The final whistle has gone, the bonus is not in yet
  played: { started: true, finished: false, finished_provisional: true },
  final: { started: true, finished: true, finished_provisional: true }
};

const typeOf = (id) => (id < 10 ? 1 : Math.floor(id / 10) + 1);

export function createLiveWorld({ state = 'played' } = {}) {
  const world = {
    gw: GW,
    processed: false,
    teams: {},
    players: {},
    fixtures: [],
    // Element id -> stats, the Draft feed and the main game's feed
    draft: {},
    main: {},
    draftFixtures: [],
    // FPL's own substitutions, listed once it has processed the gameweek
    subs: [],
    picks: SQUAD.map((element, i) => ({ element, position: i + 1, multiplier: 1 })),
    entries: [{ entry_id: ENTRY, entry_name: 'First FC', player_first_name: 'Test', player_last_name: 'Manager' }],
    // Names of client methods that fail
    down: new Set(),
    calls: [],
    addPlayer,
    addFixture,
    setMatch: (id, change) => {
      const match = world.fixtures.find((f) => f.team_h === id);
      Object.assign(match, STATES[change] ?? change);
    },
    removeMatch: (id) => {
      world.fixtures = world.fixtures.filter((f) => f.team_h !== id);
    },
    play: (id, minutes, total_points, fields = {}) => {
      world.draft[id] = { minutes, total_points, ...fields };
    },
    view: () => processor.getLiveTeam(LEAGUE, ENTRY)
  };

  function addPlayer(id, fields = {}) {
    world.players[id] = {
      id, code: 5000 + id, web_name: `P${id}`, first_name: 'F', second_name: `L${id}`,
      element_type: typeOf(id), team: id, status: 'a', news: '', chance_of_playing_next_round: null, ...fields
    };
    world.teams[id] ??= { id, name: `Club ${id}`, short_name: `C${id}` };
    return id;
  }

  function addFixture(team_h, team_a, matchState = 'played', fields = {}) {
    const fixture = {
      id: 900 + world.fixtures.length, event: world.gw, team_h, team_a,
      kickoff_time: '2026-12-26T15:00:00Z', ...STATES[matchState], ...fields
    };
    world.fixtures.push(fixture);
    return fixture;
  }

  for (const id of SQUAD) {
    addPlayer(id);
    addFixture(id, 500 + id, state);
    addPlayer(500 + id, { element_type: 2 });
    delete world.teams[500 + id];
    if (state !== 'upcoming') world.play(500 + id, 90, 5, { bonus: 3, bps: 50 });
    world.play(id, state === 'upcoming' ? 0 : 90, state === 'upcoming' ? 0 : 2);
  }

  const answer = (name, value) => async (...args) => {
    world.calls.push([name, ...args]);
    if (world.down.has(name)) throw new Error(`${name} down`);
    return value(...args);
  };
  const processor = new LeagueDataProcessor({
    getGameweekState: answer('getGameweekState', () => ({ current_gw: world.gw, finished: world.processed })),
    getPlayersMap: answer('getPlayersMap', () => world.players),
    getTeamsMap: answer('getTeamsMap', () => world.teams),
    getEventLive: answer('getEventLive', () => ({
      elements: Object.fromEntries(Object.entries(world.draft).map(([id, stats]) => [id, { stats }])),
      fixtures: world.draftFixtures
    })),
    getFixtures: answer('getFixtures', () => world.fixtures),
    getFplEventLive: answer('getFplEventLive', () => ({
      elements: Object.entries(world.main).map(([id, stats]) => ({ id: Number(id) + 1000, stats }))
    })),
    getFplPlayersMap: answer('getFplPlayersMap', () =>
      Object.fromEntries(
        Object.values(world.players).map((p) => [p.id + 1000, { web_name: p.web_name, team: p.team }])
      )
    ),
    getEntryEvent: answer('getEntryEvent', () => ({ picks: world.picks, subs: world.subs })),
    getLeagueDetails: answer('getLeagueDetails', () => ({ league_entries: world.entries }))
  });
  world.processor = processor;
  return world;
}

export const idsOf = (players) => players.map((p) => p.id);
export const playerIn = (view, id) => [...view.starting_xi, ...view.bench].find((p) => p.id === id);
