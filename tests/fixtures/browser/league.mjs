/**
 * One made-up season as FPL would serve it, 17 gameweeks in. The clubs are
 * real (their badges and jerseys are files in static/); players, managers,
 * teams and results are generated, always the same way. Everything derives
 * from the players' match stats, so tables, pitches, player cards and
 * transfers agree with each other. Field names and types follow the answers
 * recorded in tests/fixtures/player-123.json and scripts/fixtures/.
 */
export const HOME = {
  id: 4242, // tests/helpers/env.mjs configures it as the home league
  name: 'Harbour Lane Draft',
  managers: [
    { entry_id: 3001, entry_name: 'Nightjar FC', player_first_name: 'Ines', player_last_name: 'Kovarsson' },
    { entry_id: 3002, entry_name: 'The Unstoppable Wanderers', player_first_name: 'Bartholomew', player_last_name: 'Featherstone' },
    { entry_id: 3003, entry_name: 'Offside Again', player_first_name: 'Tomo', player_last_name: 'Lind' }
  ]
};
export const GUEST = {
  id: 777,
  name: 'Thursday Night League',
  managers: [
    { entry_id: 4001, entry_name: 'Nuts & <b>Bolts</b>', player_first_name: 'Ada', player_last_name: 'Quill' },
    { entry_id: 4002, entry_name: 'Second Wind', player_first_name: 'Bo', player_last_name: 'Marsh' },
    { entry_id: 4003, entry_name: 'Late Fitness Test', player_first_name: 'Cleo', player_last_name: 'Dunn' },
    { entry_id: 4004, entry_name: 'Row Z', player_first_name: 'Dag', player_last_name: 'Ferro' }
  ]
};

export const CURRENT_GW = 17;
const LAST_GW = 38;
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

// Fridays 17:30 UTC from August 21
const deadlineMs = (gw) => Date.UTC(2026, 7, 21, 17, 30) + (gw - 1) * 7 * DAY;
export const deadlineOf = (gw) => new Date(deadlineMs(gw)).toISOString();
const waiversOf = (gw) => new Date(deadlineMs(gw) - DAY).toISOString();

/** Wednesday between gameweeks 17 and 18, waivers still open. */
export const BETWEEN_GAMEWEEKS = '2026-12-16T12:00:00Z';
/** Sunday 15:00 of gameweek 17: some matches over, some on, some to come. */
export const DURING_GAMEWEEK = '2026-12-13T15:00:00Z';

const CLUBS = [
  ['ARS', 'Arsenal'], ['AVL', 'Aston Villa'], ['BOU', 'Bournemouth'], ['BRE', 'Brentford'], ['BHA', 'Brighton'],
  ['CHE', 'Chelsea'], ['COV', 'Coventry'], ['CRY', 'Crystal Palace'], ['EVE', 'Everton'], ['FUL', 'Fulham'],
  ['HUL', 'Hull'], ['IPS', 'Ipswich'], ['LEE', 'Leeds'], ['LIV', 'Liverpool'], ['MCI', 'Man City'],
  ['MUN', 'Man Utd'], ['NEW', 'Newcastle'], ['NFO', "Nott'm Forest"], ['SUN', 'Sunderland'], ['TOT', 'Spurs']
];
const teams = CLUBS.map(([short_name, name], i) => ({ id: i + 1, code: i + 1, name, short_name }));

// ============== PLAYERS ==============

const STARTS = ['Bram', 'Cor', 'Dal', 'Fen', 'Gar', 'Hol', 'Kes', 'Lor', 'Mar', 'Nor', 'Pel', 'Ros'];
const ENDS = ['ley', 'ton', 'wick', 'ini', 'berg', 'ado', 'mann', 'ović', 'sen', 'eaux'];
const FIRST_NAMES = ['Aron', 'Ben', 'Caio', 'Dario', 'Emil', 'Finn', 'Goran', 'Hugo'];
const SPECIAL_NAMES = { 7: 'Sørlund', 9: 'Montgomery-Blackwood', 30: 'Van der Waterberg' };

// Six players a club: one goalkeeper, two defenders, two midfielders, a forward
const CLUB_SHAPE = [1, 2, 2, 3, 3, 4];
const POINTS_PER_GOAL = { 1: 10, 2: 6, 3: 5, 4: 4 };
const POINTS_PER_CLEAN_SHEET = { 1: 4, 2: 4, 3: 1, 4: 0 };

const FPL_ID_OFFSET = 500;

const players = Array.from({ length: 120 }, (_, i) => ({
  // Draft ids, main game ids and codes never overlap: mixing them up shows
  id: 101 + i,
  code: 90001 + i,
  web_name: SPECIAL_NAMES[i] ?? STARTS[i % 12] + ENDS[Math.floor(i / 12)],
  first_name: FIRST_NAMES[i % 8],
  element_type: CLUB_SHAPE[i % 6],
  team: Math.floor(i / 6) + 1
}));
const playerById = new Map(players.map((p) => [p.id, p]));

// Always the same sequence for a seed (mulberry32)
function random(seed) {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
}

// ============== FIXTURES AND MATCH STATS ==============

const KICKOFF_HOURS = [19, 21.5, 21.5, 21.5, 24, 44.5, 44.5, 44.5, 47, 50]; // after the deadline

// Round robin (circle method), home and away swapped in the second half
function pairings(gw) {
  const round = (gw - 1) % 19;
  const ring = Array.from({ length: 19 }, (_, i) => ((i + round) % 19) + 1);
  const pairs = [[20, ring[0]], ...Array.from({ length: 9 }, (_, i) => [ring[i + 1], ring[18 - i]])];
  return pairs.map(([a, b], i) => ((gw + i) % 2 === (gw > 19 ? 1 : 0) ? [a, b] : [b, a]));
}

const strength = (teamId) => 2 + ((teamId * 7) % 4);

function matchStats(player, gw) {
  const next = random(player.id * 1000 + gw);
  const share = next();
  const minutes = share < 0.1 ? 0 : share < 0.2 ? 25 : 90;
  const isAttacker = player.element_type > 2;
  const goals = minutes && next() < (isAttacker ? 0.22 : 0.04) ? 1 + (next() < 0.2) : 0;
  const assists = minutes && next() < (isAttacker ? 0.2 : 0.08) ? 1 : 0;
  return {
    minutes,
    starts: minutes === 90 ? 1 : 0,
    goals_scored: goals,
    assists,
    yellow_cards: minutes && next() < 0.12 ? 1 : 0,
    red_cards: 0,
    own_goals: 0,
    penalties_saved: 0,
    penalties_missed: 0,
    saves: player.element_type === 1 && minutes ? Math.floor(next() * 7) : 0,
    defensive_contribution: minutes ? Math.floor(next() * (player.element_type === 2 ? 14 : 9)) : 0,
    expected_goals: (goals * 0.6 + next() * 0.3).toFixed(2),
    expected_assists: (assists * 0.5 + next() * 0.2).toFixed(2)
  };
}

const noStats = () => ({
  minutes: 0, starts: 0, goals_scored: 0, assists: 0, yellow_cards: 0, red_cards: 0, own_goals: 0,
  penalties_saved: 0, penalties_missed: 0, saves: 0, defensive_contribution: 0, clean_sheets: 0,
  goals_conceded: 0, bonus: 0, bps: 0, total_points: 0, expected_goals: '0.00', expected_assists: '0.00',
  expected_goal_involvements: '0.00', expected_goals_conceded: '0.00'
});

function playFixture(fixture) {
  const squadOf = (teamId) => players.filter((p) => p.team === teamId).map((player) => ({ player, stats: matchStats(player, fixture.event) }));
  const home = squadOf(fixture.team_h);
  const away = squadOf(fixture.team_a);
  const goalsOf = (side) => side.reduce((total, { stats }) => total + stats.goals_scored, 0);
  fixture.team_h_score = goalsOf(home);
  fixture.team_a_score = goalsOf(away);

  const everyone = [];
  for (const [side, conceded] of [[home, fixture.team_a_score], [away, fixture.team_h_score]]) {
    for (const { player, stats } of side) {
      const type = player.element_type;
      const played = stats.minutes > 0;
      stats.goals_conceded = played ? conceded : 0;
      stats.clean_sheets = stats.minutes >= 60 && conceded === 0 ? 1 : 0;
      stats.expected_goal_involvements = (Number(stats.expected_goals) + Number(stats.expected_assists)).toFixed(2);
      stats.expected_goals_conceded = (played ? conceded * 0.8 + 0.2 : 0).toFixed(2);
      stats.bps = played
        ? 6 + stats.goals_scored * 24 + stats.assists * 9 + stats.clean_sheets * 12 + stats.defensive_contribution + (player.id % 5)
        : 0;
      stats.bonus = 0;
      stats.total_points =
        (stats.minutes >= 60 ? 2 : played ? 1 : 0) +
        stats.goals_scored * POINTS_PER_GOAL[type] +
        stats.assists * 3 +
        stats.clean_sheets * POINTS_PER_CLEAN_SHEET[type] +
        Math.floor(stats.saves / 3) -
        stats.yellow_cards -
        (type <= 2 ? Math.floor(stats.goals_conceded / 2) : 0) +
        (type > 1 && stats.defensive_contribution >= (type === 2 ? 10 : 12) ? 2 : 0);
      everyone.push({ player, stats });
    }
  }
  if (fixture.finished) {
    everyone
      .sort((a, b) => b.stats.bps - a.stats.bps || a.player.id - b.player.id)
      .slice(0, 3)
      .forEach(({ stats }, i) => {
        stats.bonus = 3 - i;
        stats.total_points += 3 - i;
      });
  }
  const list = (key) => {
    const of = (teamId) =>
      everyone
        .filter(({ player, stats }) => player.team === teamId && stats[key] > 0)
        .sort((a, b) => b.stats[key] - a.stats[key])
        .map(({ player, stats }) => ({ element: player.id + FPL_ID_OFFSET, value: stats[key] }));
    return { identifier: key, h: of(fixture.team_h), a: of(fixture.team_a) };
  };
  fixture.stats = ['goals_scored', 'assists', 'yellow_cards', 'saves', 'bonus', 'bps', 'defensive_contribution'].map(list);
  return everyone;
}

/** `during` leaves gameweek 17 unfinished: 5 matches over, 3 on, 2 to come. */
function buildSeason({ during }) {
  const fixtures = [];
  const live = {};
  for (let gw = 1; gw <= LAST_GW; gw++) {
    live[gw] = Object.fromEntries(players.map((p) => [p.id, { stats: noStats() }]));
    pairings(gw).forEach(([team_h, team_a], i) => {
      const isLiveGw = during && gw === CURRENT_GW;
      const started = gw <= CURRENT_GW && !(isLiveGw && i >= 8);
      const over = started && !(isLiveGw && i >= 5);
      const fixture = {
        id: (gw - 1) * 10 + i + 1,
        event: gw,
        kickoff_time: new Date(deadlineMs(gw) + KICKOFF_HOURS[i] * HOUR).toISOString(),
        team_h,
        team_a,
        team_h_difficulty: strength(team_a),
        team_a_difficulty: strength(team_h),
        team_h_score: null,
        team_a_score: null,
        started,
        finished: over && !isLiveGw,
        finished_provisional: over,
        minutes: over ? 90 : started ? 60 : 0,
        stats: []
      };
      if (started) for (const { player, stats } of playFixture(fixture)) live[gw][player.id] = { stats };
      fixtures.push(fixture);
    });
  }
  return { fixtures, live };
}

// ============== LEAGUES ==============

const ofType = (type) => players.filter((p) => p.element_type === type).map((p) => p.id);
const SQUAD_SHAPE = { 1: 2, 2: 5, 3: 5, 4: 3 };

/** Squads dealt out in turns; the free agents are whoever is left. */
function draftSquads(managers) {
  return managers.map((_, m) =>
    Object.fromEntries(
      Object.entries(SQUAD_SHAPE).map(([type, count]) => [
        type,
        Array.from({ length: count }, (_, i) => ofType(Number(type))[i * managers.length + m])
      ])
    )
  );
}

// 4-4-2, then the bench: goalkeeper, defender, midfielder, forward
const lineup = ({ 1: gk, 2: def, 3: mid, 4: fwd }) => [
  gk[0], ...def.slice(0, 4), ...mid.slice(0, 4), ...fwd.slice(0, 2), gk[1], def[4], mid[4], fwd[2]
];

// [gameweek, manager index, position, index in that part of the squad, index
// of the player coming in among all of that position, kind, result]
const MOVES = [
  [3, 0, 3, 2, 20, 'w', 'a'],
  [3, 1, 3, 1, 20, 'w', 'di'],
  [5, 1, 2, 4, 22, 'f', 'a'],
  [8, 2, 4, 0, 12, 'w', 'a'],
  [11, 0, 2, 1, 25, 'w', 'a'],
  [11, 2, 2, 3, 25, 'w', 'di'],
  [14, 1, 4, 2, 15, 'w', 'a'],
  [16, 0, 1, 1, 9, 'f', 'a']
];

function buildLeague({ id, name, managers }, { live, moves }) {
  const squads = draftSquads(managers);
  const drafted = structuredClone(squads);
  const transactions = [];
  const picksOf = {};
  for (let gw = 1; gw <= CURRENT_GW; gw++) {
    for (const [event, m, type, index, incoming, kind, result] of moves) {
      if (event !== gw) continue;
      const element_in = ofType(type)[incoming];
      transactions.push({
        id: 7000 + transactions.length,
        entry: managers[m].entry_id,
        event,
        kind,
        result,
        added: new Date(deadlineMs(gw) - DAY + transactions.length * 1000).toISOString(),
        element_in,
        element_out: squads[m][type][index]
      });
      if (result === 'a') squads[m][type][index] = element_in;
    }
    managers.forEach((manager, m) => {
      picksOf[`${manager.entry_id}:${gw}`] = lineup(squads[m]);
    });
  }

  const histories = managers.map(({ entry_id }) => {
    let total = 0;
    return Array.from({ length: CURRENT_GW }, (_, i) => {
      const event = i + 1;
      const points = picksOf[`${entry_id}:${event}`]
        .slice(0, 11)
        .reduce((sum, element) => sum + live[event][element].stats.total_points, 0);
      total += points;
      return { event, points, total_points: total };
    });
  });
  const totalAt = (m, gw) => histories[m][gw - 1].total_points;
  const rankAt = (m, gw) => 1 + managers.filter((_, other) => totalAt(other, gw) > totalAt(m, gw)).length;

  // Snake draft: 1-2-3, 3-2-1, 1-2-3 ...
  const choices = [];
  for (let round = 1; round <= 15; round++) {
    const order = managers.map((_, m) => m);
    if (round % 2 === 0) order.reverse();
    order.forEach((m, i) => {
      const roster = [...drafted[m][3], ...drafted[m][4], ...drafted[m][2], ...drafted[m][1]];
      choices.push({
        index: choices.length + 1,
        round,
        pick: i + 1,
        entry: managers[m].entry_id,
        element: roster[round - 1],
        was_auto: round === 15 && m === 1,
        seconds_to_pick: null
      });
    });
  }

  const ownerOf = new Map(squads.flatMap((squad, m) => Object.values(squad).flat().map((element) => [element, managers[m].entry_id])));
  return {
    details: {
      league: { id, name, scoring: 'c', transaction_mode: 'waivers' },
      league_entries: managers.map((manager, m) => ({
        ...manager,
        id: 50000 + manager.entry_id,
        short_name: manager.player_first_name[0] + manager.player_last_name[0],
        waiver_pick: managers.length - m
      })),
      standings: managers.map((manager, m) => ({
        league_entry: 50000 + manager.entry_id,
        rank: rankAt(m, CURRENT_GW),
        last_rank: rankAt(m, CURRENT_GW - 1),
        event_total: histories[m][CURRENT_GW - 1].points,
        total: totalAt(m, CURRENT_GW)
      }))
    },
    status: players.map((p) => ({ element: p.id, owner: ownerOf.get(p.id) ?? null, status: ownerOf.has(p.id) ? 'o' : 'a' })),
    transactions,
    choices,
    histories: Object.fromEntries(managers.map((manager, m) => [manager.entry_id, histories[m]])),
    picksOf
  };
}

const asPicks = (elements) =>
  elements.map((element, i) => ({ element, position: i + 1, is_captain: false, is_vice_captain: false, multiplier: 1 }));

// ============== FPL'S ANSWERS ==============

const DRAFT = 'https://draft.premierleague.com/api';
const FPL = 'https://fantasy.premierleague.com/api';

const seasons = {};

/**
 * `answers` maps a URL to what FPL says there. Built once per kind and copied
 * for each test, because the server and the tests change what they are given.
 */
export function buildFpl({ during = false } = {}) {
  const season = (seasons[during] ??= build(during));
  return structuredClone(season);
}

function build(during) {
  const { fixtures, live } = buildSeason({ during });
  const home = buildLeague(HOME, { live, moves: MOVES });
  const guest = buildLeague(GUEST, { live, moves: [] });

  const playedGws = Array.from({ length: CURRENT_GW }, (_, i) => i + 1);
  const total = (id, key) => playedGws.reduce((sum, gw) => sum + Number(live[gw][id].stats[key]), 0);
  const recent = (id) => playedGws.slice(-4).reduce((sum, gw) => sum + live[gw][id].stats.total_points, 0) / 4;
  const elements = players.map((p, i) => ({
    ...p,
    second_name: p.web_name,
    status: i % 23 === 4 ? 'd' : i % 41 === 40 ? 'i' : 'a',
    news: i % 23 === 4 ? 'Knock - 50% chance of playing' : i % 41 === 40 ? 'Hamstring injury - Expected back 16 Jan' : '',
    chance_of_playing_next_round: i % 23 === 4 ? 50 : i % 41 === 40 ? 0 : null,
    form: recent(p.id).toFixed(1),
    ep_next: null,
    total_points: total(p.id, 'total_points'),
    minutes: total(p.id, 'minutes')
  }));
  const mainElements = elements.map((p) => ({
    ...p,
    id: p.id + FPL_ID_OFFSET,
    ep_next: (p.chance_of_playing_next_round === 0 ? 0 : 1 + recent(p.id) * 0.8 + (p.id % 7) / 10).toFixed(1),
    expected_goals: total(p.id, 'expected_goals').toFixed(2),
    expected_assists: total(p.id, 'expected_assists').toFixed(2),
    expected_goal_involvements: total(p.id, 'expected_goal_involvements').toFixed(2),
    expected_goals_conceded: total(p.id, 'expected_goals_conceded').toFixed(2),
    defensive_contribution_per_90: total(p.id, 'defensive_contribution') / (total(p.id, 'minutes') / 90 || 1)
  }));

  const events = Array.from({ length: LAST_GW }, (_, i) => i + 1).map((id) => ({
    id,
    name: `Gameweek ${id}`,
    deadline_time: deadlineOf(id),
    is_current: id === CURRENT_GW,
    is_next: id === CURRENT_GW + 1
  }));
  const game = {
    current_event: CURRENT_GW,
    current_event_finished: !during,
    next_event: CURRENT_GW + 1,
    processing_status: 'n',
    waivers_processed: false
  };

  const answers = {
    [`${DRAFT}/game`]: game,
    [`${DRAFT}/bootstrap-static`]: {
      elements,
      teams,
      events: { current: CURRENT_GW, next: CURRENT_GW + 1, data: events.map((e) => ({ ...e, waivers_time: waiversOf(e.id) })) },
      settings: {}
    },
    [`${FPL}/bootstrap-static/`]: { elements: mainElements, teams, events },
    [`${FPL}/fixtures/`]: fixtures,
    [`${FPL}/event/${CURRENT_GW}/live/`]: {
      elements: players.map((p) => ({ id: p.id + FPL_ID_OFFSET, stats: live[CURRENT_GW][p.id].stats }))
    }
  };
  for (const gw of playedGws) {
    answers[`${DRAFT}/event/${gw}/live`] = { elements: live[gw], fixtures: fixtures.filter((f) => f.event === gw) };
  }
  for (const [{ id }, league] of [[HOME, home], [GUEST, guest]]) {
    answers[`${DRAFT}/league/${id}/details`] = league.details;
    answers[`${DRAFT}/league/${id}/element-status`] = { element_status: league.status };
    answers[`${DRAFT}/draft/league/${id}/transactions`] = { transactions: league.transactions };
    answers[`${DRAFT}/draft/${id}/choices`] = { choices: league.choices };
    for (const [entry, history] of Object.entries(league.histories)) answers[`${DRAFT}/entry/${entry}/history`] = { history };
    for (const [key, picks] of Object.entries(league.picksOf)) {
      const [entry, gw] = key.split(':');
      answers[`${DRAFT}/entry/${entry}/event/${gw}`] = { entry_history: {}, picks: asPicks(picks), subs: [] };
    }
  }
  for (const player of players) {
    const mine = fixtures.filter((f) => [f.team_h, f.team_a].includes(player.team));
    const side = (f) => (f.team_h === player.team ? 'H' : 'A');
    const opponent = (f) => (side(f) === 'H' ? f.team_a : f.team_h);
    answers[`${DRAFT}/element-summary/${player.id}`] = {
      history: mine
        .filter((f) => f.started)
        .map((f) => ({
          id: f.id,
          event: f.event,
          detail: `${teams[opponent(f) - 1].short_name} (${side(f)}) ${f.team_h_score}-${f.team_a_score}`,
          ...live[f.event][player.id].stats
        })),
      fixtures: mine
        .filter((f) => !f.started)
        .map((f) => ({
          event: f.event,
          opponent: opponent(f),
          is_home: side(f) === 'H',
          difficulty: side(f) === 'H' ? f.team_h_difficulty : f.team_a_difficulty,
          kickoff_time: f.kickoff_time,
          started: false,
          finished: false
        }))
    };
  }

  // Free agents nobody touches, saved as the Scout's squads for three weeks:
  // the XI (3-4-3), then the bench with its goalkeeper first
  const free = (type, from, count) => ofType(type).slice(-from).slice(0, count);
  const [gk, def, mid, fwd] = [free(1, 2, 2), free(2, 5, 5), free(3, 5, 5), free(4, 3, 3)];
  const scoutSquad = [gk[0], ...def.slice(0, 3), ...mid.slice(0, 4), ...fwd, gk[1], mid[4], def[3], def[4]];
  const scoutRows = Object.fromEntries(
    [15, 16, 17].map((event) => [
      event,
      {
        event,
        squad: scoutSquad.map((id, i) => ({ id, xp: Number((5 - (i % 11) * 0.2).toFixed(2)) })),
        deadline: deadlineOf(event),
        saved_at: new Date(deadlineMs(event) - HOUR).toISOString()
      }
    ])
  );
  return { answers, game, scoutRows };
}

export const playerNamed = (webName) => players.find((p) => p.web_name === webName);
export const nameOf = (id) => playerById.get(id).web_name;
