/**
 * The finished 2025/26 season: what the Legacy tab stores, and every manager's
 * lineups and points as FPL published them. Real names, so nothing from these
 * files is copied into fixtures or printed.
 */
import { readFileSync } from 'node:fs';

const read = (file) => JSON.parse(readFileSync(new URL(`../../${file}`, import.meta.url), 'utf8'));

export const legacy = read('static/legacy/2025-26.json');
export const sweep = read('scripts/fixtures/sweep-2025-26.json');

export const GAMEWEEKS = Array.from({ length: 38 }, (_, i) => i + 1);

export const leagueEntries = legacy.story.series.map((s) => ({
  entry_id: s.entry_id,
  entry_name: s.entry_name,
  // The stored name is already joined
  player_first_name: s.manager,
  player_last_name: ''
}));

export const officialPoints = (entryId, gw) =>
  legacy.story.series.find((s) => s.entry_id === entryId).gw_points[gw - 1];

export const eventLive = (gw) => ({
  elements: Object.fromEntries(
    Object.entries(sweep.live[gw]).map(([id, { m, p }]) => [id, { stats: { minutes: m, total_points: p } }])
  )
});

export const pointsOf = (elementId, gw) => sweep.live[gw][elementId]?.p ?? 0;

/**
 * Which clubs had no match, or two, in a gameweek. The sweep has no fixtures
 * and no clubs, only everybody's minutes, but the clubs can be read out of it:
 * the ids FPL gave out before the season (1 to 658) go club by club, each club
 * from goalkeepers to forwards, so a goalkeeper after a forward starts the
 * next one. That gives 20 clubs in alphabetical order. A club whose players
 * have no minutes had no match (one or two may have minutes: they moved in
 * January and played for the new club); one where three or more players have
 * over 90 minutes had two (one or two such players moved to a club that had).
 *
 * Real: who had no match or two, the minutes, points, lineups and official
 * substitutions. Not in the data and made up by goldenFixtures: who played
 * whom (every club meets an opponent of its own, whose one player holds the
 * confirmed bonus, since the points of the season contain the bonus already).
 * A player who came during the season has no club here unless the Legacy file
 * names it; he gets a club of his own with one match a gameweek. Clubs in the
 * Legacy file are those at the end of the season, right for the gameweeks that
 * matter: all blank and double ones came after January.
 */
const CLUBS = [
  'ARS', 'AVL', 'BOU', 'BRE', 'BHA', 'BUR', 'CHE', 'CRY', 'EVE', 'FUL',
  'LEE', 'LIV', 'MCI', 'MUN', 'NEW', 'NFO', 'SUN', 'TOT', 'WHU', 'WOL'
];
const LAST_PRESEASON_ID = 658;

const clubAtStart = {};
for (let id = 1, club = 0; id <= LAST_PRESEASON_ID; id++) {
  if (sweep.element_types[id] < sweep.element_types[id - 1]) club += 1;
  clubAtStart[id] = CLUBS[club];
}

const clubInLegacy = {};
for (const { element, team } of legacy.draft.rounds.flatMap((r) => r.picks)) clubInLegacy[element] = team;
for (const move of [...legacy.transfers.best_pickups, ...legacy.transfers.worst_drops]) {
  for (const { id, team } of [move.player_in, move.player_out]) clubInLegacy[id] = team;
}

/** Short name, or null for a player the data does not say it for. */
export const clubOf = (elementId) => clubInLegacy[elementId] ?? clubAtStart[elementId] ?? null;

const matchCounts = {};
for (const gw of GAMEWEEKS) {
  matchCounts[gw] = Object.fromEntries(
    CLUBS.map((club) => {
      const minutes = Object.keys(clubAtStart)
        .filter((id) => clubAtStart[id] === club)
        .map((id) => sweep.live[gw][id]?.m ?? 0);
      if (minutes.filter((m) => m > 0).length <= 2) return [club, 0];
      return [club, minutes.filter((m) => m > 90).length >= 3 ? 2 : 1];
    })
  );
}
export const clubsWithMatches = (gw, count) => CLUBS.filter((club) => matchCounts[gw][club] === count);

/**
 * The FPL answers getLiveTeam needs for one manager in one gameweek, with
 * every match over. `beforeSubs` gives the lineup as it was before FPL's
 * substitutions, still unprocessed.
 */
export function goldenGameweek(entryId, gw, { beforeSubs }) {
  const { picks, subs } = sweep.entry_events[entryId][gw];
  const positions = Object.fromEntries(picks.map((p) => [p.element, p.position]));
  if (beforeSubs) {
    for (const { element_in, element_out } of subs) {
      [positions[element_in], positions[element_out]] = [positions[element_out], positions[element_in]];
    }
  }
  const live = eventLive(gw);
  const players = {};
  const teams = {};
  const fixtures = [];
  const teamIds = {};
  const addTeam = (name, matches) => {
    if (teamIds[name]) return teamIds[name];
    const id = (teamIds[name] = Object.keys(teamIds).length + 1);
    teams[id] = { id, short_name: name, name };
    for (let i = 0; i < matches; i++) {
      const opponent = 1000 * (i + 1) + id;
      fixtures.push({
        id: opponent, event: gw, team_h: id, team_a: opponent, started: true, finished: true, finished_provisional: true
      });
      const player = 100000 + opponent;
      players[player] = { id: player, team: opponent, element_type: 3 };
      live.elements[player] = { stats: { minutes: 90, bonus: 3 } };
    }
    return id;
  };
  for (const { element } of picks) {
    const club = clubOf(element);
    const team = club ? addTeam(club, matchCounts[gw][club]) : addTeam(`of ${element}`, 1);
    players[element] = { id: element, web_name: `P${element}`, element_type: sweep.element_types[element], team };
  }
  return {
    getGameweekState: async () => ({ current_gw: gw, finished: !beforeSubs }),
    getPlayersMap: async () => players,
    getTeamsMap: async () => teams,
    getEventLive: async () => live,
    getFixtures: async () => fixtures,
    getFplEventLive: async () => ({ elements: [] }),
    getFplPlayersMap: async () => ({}),
    getEntryEvent: async () => ({
      picks: picks.map(({ element }) => ({ element, position: positions[element], multiplier: 1 })),
      subs: beforeSubs ? [] : subs
    }),
    getLeagueDetails: async () => ({ league_entries: leagueEntries })
  };
}
