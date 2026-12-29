/** Made-up data in the shapes the API routes return, for the static/app.js tests */

export const ANA = 101;
export const BORIS = 102;
export const CECA = 103;

export const STANDINGS = [
  { rank: 1, movement: 'up', entry_id: ANA, entry_name: 'Alpha', player_name: 'Ana One', gw_points: 61, total_points: 903 },
  { rank: 2, movement: 'down', entry_id: BORIS, entry_name: 'Bravo', player_name: 'Boris Two', gw_points: 44, total_points: 880 },
  { rank: 3, movement: 'same', entry_id: CECA, entry_name: 'Charlie', player_name: 'Ceca Three', gw_points: 39, total_points: 812 }
];

// Gameweek 19 opens January, so the halfway pot is due while the month is
// still running
export const CALENDAR = {
  '2026-08': [1, 2],
  '2026-09': [3, 4, 5],
  '2026-10': [6, 7, 8, 9],
  '2026-11': [10, 11, 12],
  '2026-12': [13, 14, 15, 16, 17, 18],
  '2027-01': [19, 20, 21, 22, 23],
  '2027-02': [24, 25, 26],
  '2027-03': [27, 28, 29],
  '2027-04': [30, 31, 32, 33, 34],
  '2027-05': [35, 36, 37, 38]
};

/**
 * What getMonthlyPoints in server/data-processor.js returns. `points` is
 * (entryId, gw) => number, `finalised` the last settled gameweek and `live`
 * says that the one after it is being played.
 */
export function monthlyData({ points, finalised, live = false, ids = [ANA, BORIS, CECA] }) {
  const last = live ? finalised + 1 : finalised;
  const months = [];
  for (const [month_key, gws] of Object.entries(CALENDAR)) {
    const started = gws.filter((gw) => gw <= last);
    if (!started.length) continue;
    const byLastGameweeks = (a, b) => {
      if (a.total_points !== b.total_points) return b.total_points - a.total_points;
      for (let i = started.length - 1; i >= 0; i--) {
        const diff = b.gameweeks[i].points - a.gameweeks[i].points;
        if (diff) return diff;
      }
      return 0;
    };
    const entries = ids
      .map((id) => {
        const gameweeks = started.map((gw) => ({ gw, points: points(id, gw) }));
        const named = STANDINGS.find((s) => s.entry_id === id);
        return {
          entry_id: id,
          entry_name: named?.entry_name ?? `Team ${id}`,
          player_name: named?.player_name ?? `Manager ${id}`,
          total_points: gameweeks.reduce((sum, g) => sum + g.points, 0),
          gameweeks
        };
      })
      .sort(byLastGameweeks)
      .map((entry, i) => ({ ...entry, rank: i + 1 }));
    months.push({
      month_name: month_key,
      month_key,
      entries,
      winner: entries[0],
      total_gws: gws.length,
      played_gws: gws.filter((gw) => gw <= finalised).length
    });
  }
  return months;
}

/** A Pick team squad: element ids 1 to 15 in saved order, bench goalkeeper at 12 */
export function squad(formation = '4-4-2') {
  const [def, mid, fwd] = formation.split('-').map(Number);
  const line = (pos, n) => Array(n).fill(pos);
  const xi = ['GKP', ...line('DEF', def), ...line('MID', mid), ...line('FWD', fwd)];
  const bench = ['GKP', ...line('DEF', 5 - def), ...line('MID', 5 - mid), ...line('FWD', 3 - fwd)];
  return [...xi, ...bench].map((pos, i) => ({
    element: i + 1,
    position: i + 1,
    pos,
    web_name: `${pos}${i + 1}`,
    full_name: `Player ${i + 1}`,
    team_short: 'ARS',
    code: 1000 + i,
    ep_next: 2,
    opponent_label: 'CHE (H)'
  }));
}

export const team = (formation, extra = {}) => ({
  event: 19,
  deadline: '2026-12-30T17:30:00Z',
  picks: squad(formation),
  link: { expires_in_s: 1800, refresh_count: 2 },
  ...extra
});

export const freeAgent = (element, extra = {}) => ({
  element,
  pos: 'MID',
  web_name: `Agent${element}`,
  full_name: `Free Agent ${element}`,
  team_short: 'CHE',
  code: 5000 + element,
  status: 'a',
  news: '',
  chance: null,
  form: 3,
  total_points: 40,
  ep_next: 3.5,
  ...extra
});

export const claim = (playerIn, playerOut) => ({
  element_in: playerIn.element,
  element_out: playerOut.element,
  player_in: playerIn,
  player_out: playerOut
});

export const transactions = (extra = {}) => ({
  mode: 'waivers',
  event: 19,
  waivers_time: '2026-12-29T17:30:00Z',
  deadline: '2026-12-30T17:30:00Z',
  waiver_order: [
    { waiver_pick: 1, entry_name: 'Bravo', me: false },
    { waiver_pick: 2, entry_name: 'Alpha', me: true }
  ],
  squad: squad(),
  claims: [],
  processed: [],
  link: { expires_in_s: 1800, refresh_count: 0 },
  ...extra
});

/** A device connected to Ana's FPL account */
export const LINKED = { [`fpl_link_${ANA}`]: 'key-ana' };
export const LINK_CONFIG = {
  enabled: true,
  authorize_url: 'https://login.example/authorize',
  client_id: 'client-1',
  redirect_uri: 'https://draft.premierleague.com/',
  scope: 'openid profile offline_access'
};

export const livePlayer = (id, extra = {}) => ({
  id,
  code: 7000 + id,
  name: `Live${id}`,
  full_name: `Live Player ${id}`,
  position: 'MID',
  team: 'ARS',
  team_name: 'Arsenal',
  team_color: '#ef0107',
  points: 2,
  display_points: 2,
  bonus: 0,
  bonus_provisional: false,
  bps: 10,
  minutes: 90,
  started: true,
  multiplier: 1,
  goals: 0,
  assists: 0,
  clean_sheet: 0,
  goals_conceded: 0,
  saves: 0,
  yellow_cards: 0,
  red_cards: 0,
  own_goals: 0,
  penalties_saved: 0,
  penalties_missed: 0,
  defensive_contribution: 0,
  expected_goals: 0,
  expected_assists: 0,
  expected_goals_conceded: 0,
  chance_of_playing: null,
  news: '',
  opponent: 'CHE',
  opponent_label: 'CHE (H)',
  has_played: true,
  fixture_started: true,
  fixture_finished: false,
  ...extra
});

export const liveTeam = (extra = {}) => ({
  timestamp: '2026-12-28T10:00:00Z',
  lineup_available: true,
  total_points: 47,
  bench_points: 6,
  formation: '1-1-1',
  starting_xi: [
    livePlayer(1, { position: 'GK' }),
    livePlayer(2, { position: 'DEF' }),
    livePlayer(3),
    livePlayer(4, { position: 'FWD' })
  ],
  bench: [livePlayer(5)],
  live_status: { has_fixtures_scheduled: true, all_finished: false, live: true, next_kickoff: null },
  ...extra
});
