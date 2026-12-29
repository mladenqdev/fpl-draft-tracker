/**
 * Scout team: every gameweek the best XI that could be fielded from the players
 * nobody in the league owns, by expected points. Before the deadline it is
 * recomputed from the current free agents and saved; at the deadline the last
 * saved squad freezes and is scored like any other team (autosubs in bench
 * order), so the managers can be measured against the waiver wire.
 *
 * Saved squads live in Supabase (`scout_teams`) in production and in a
 * gitignored file in local dev.
 */
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { config } from './config.js';
import { supabaseRest } from './supabase.js';

const isLocalDev = process.env.VERCEL !== '1';
const DEV_STORE_PATH =
  process.env.SCOUT_TEAM_STORE_FILE ||
  path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '.scout-teams.local.json');

const SQUAD_SHAPE = { 1: 2, 2: 5, 3: 5, 4: 3 };
const XI_LIMITS = { 2: [3, 5], 3: [2, 5], 4: [1, 3] };
const POSITION = { 1: 'GK', 2: 'DEF', 3: 'MID', 4: 'FWD' };
const SAVE_EVERY_MS = 5 * 60 * 1000;

const round = (value, digits = 1) => {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
};
const sum = (list, pick) => list.reduce((total, item) => total + pick(item), 0);

// ============== STORAGE ==============

// Local runs never write to the production table
const storeKind = () => (isLocalDev ? 'file' : config.pushConfigured() ? 'supabase' : null);

function readDevFile() {
  try {
    return JSON.parse(fs.readFileSync(DEV_STORE_PATH, 'utf8'));
  } catch (e) {
    if (e.code === 'ENOENT') return {};
    throw e;
  }
}

const store = {
  async list(leagueId) {
    if (storeKind() === 'supabase') {
      const res = await supabaseRest(
        `scout_teams?league_id=eq.${leagueId}&select=event,squad,saved_at&order=event.asc`
      );
      return res.data || [];
    }
    if (storeKind() !== 'file') return [];
    return Object.values(readDevFile()[leagueId] || {}).sort((a, b) => a.event - b.event);
  },

  async put(leagueId, row) {
    if (storeKind() === 'supabase') {
      await supabaseRest('scout_teams?on_conflict=league_id,event', {
        method: 'POST',
        body: { league_id: leagueId, ...row }
      });
      return;
    }
    if (storeKind() !== 'file') return;
    const data = readDevFile();
    data[leagueId] = { ...(data[leagueId] || {}), [row.event]: row };
    const tmp = `${DEV_STORE_PATH}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
    fs.renameSync(tmp, DEV_STORE_PATH);
  }
};

// ============== SELECTION ==============

// Highest expected points first; season points, then id, settle ties so the
// same pool always gives the same team
const byXp = (a, b) => b.xp - a.xp || b.total_points - a.total_points || a.id - b.id;

// Best legal XI out of any group of players, plus the bench in the order it
// comes on (goalkeeper first, then by expected points)
export function bestXi(players) {
  const ranked = { 1: [], 2: [], 3: [], 4: [] };
  for (const p of [...players].sort(byXp)) ranked[p.element_type]?.push(p);

  let best = null;
  for (let def = XI_LIMITS[2][0]; def <= XI_LIMITS[2][1]; def++) {
    for (let mid = XI_LIMITS[3][0]; mid <= XI_LIMITS[3][1]; mid++) {
      const fwd = 10 - def - mid;
      if (fwd < XI_LIMITS[4][0] || fwd > XI_LIMITS[4][1]) continue;
      if (ranked[1].length < 1 || ranked[2].length < def || ranked[3].length < mid || ranked[4].length < fwd) {
        continue;
      }
      const xi = [
        ranked[1][0],
        ...ranked[2].slice(0, def),
        ...ranked[3].slice(0, mid),
        ...ranked[4].slice(0, fwd)
      ];
      const xp = sum(xi, (p) => p.xp);
      if (!best || xp > best.xp) best = { xi, xp, formation: `${def}-${mid}-${fwd}` };
    }
  }
  if (!best) return null;

  const starting = new Set(best.xi.map((p) => p.id));
  const bench = players
    .filter((p) => !starting.has(p.id))
    .sort((a, b) => (b.element_type === 1) - (a.element_type === 1) || byXp(a, b));
  return { ...best, bench };
}

// The squad the Scout would hold: the best 2 goalkeepers, 5 defenders, 5
// midfielders and 3 forwards among the free agents
function pickSquad(freeAgents) {
  const sorted = [...freeAgents].sort(byXp);
  return Object.entries(SQUAD_SHAPE).flatMap(([type, count]) =>
    sorted.filter((p) => p.element_type === Number(type)).slice(0, count)
  );
}

// Positions of a frozen squad. For a player FPL no longer lists it follows
// from what the squad has left to fill: the XI is saved goalkeeper first, then
// defenders, midfielders and forwards, and the bench starts with the other
// goalkeeper. Only when players of different positions are gone from both the
// XI and the bench can there be two readings; the first one is taken.
function squadTypes(squad, players) {
  const types = squad.map((s) => players[s.id]?.element_type ?? null);
  const open = { ...SQUAD_SHAPE };
  for (const type of types) if (type) open[type] -= 1;

  return types.map((known, index) => {
    if (known) return known;
    let type = 1;
    if (index !== 0 && index !== 11) {
      const from = index < 11 ? Math.max(2, types[index - 1]) : 2;
      type = [2, 3, 4].find((t) => t >= from && open[t] > 0) ?? from;
    }
    open[type] -= 1;
    types[index] = type;
    return type;
  });
}

// ============== VIEW ==============

export function createScoutTeam({ client, processor }) {
  let lastSave = { key: null, at: 0 };

  async function context(leagueId) {
    const [game, bootstrap, players, teams, status, details, epByCode, fixtures] = await Promise.all([
      client.getGameStatus(),
      client.getBootstrapStatic(),
      client.getPlayersMap(),
      client.getTeamsMap(),
      client.getElementStatus(leagueId),
      client.getLeagueDetails(leagueId),
      client.getEpNextByCode().catch(() => ({})),
      client.getFixtures().catch(() => [])
    ]);
    const events = Array.isArray(bootstrap.events) ? bootstrap.events : bootstrap.events?.data ?? [];
    const entries = (details.league_entries || [])
      .filter((e) => e.entry_id)
      .map((e) => ({
        entry_id: e.entry_id,
        entry_name: e.entry_name || '',
        manager: `${e.player_first_name || ''} ${e.player_last_name || ''}`.trim()
      }));
    return { game, events, players, teams, status, entries, epByCode, fixtures };
  }

  function opponentLabels(ctx, event) {
    const labels = {};
    const list = ctx.fixtures
      .filter((f) => f.event === event)
      .sort((a, b) => (a.kickoff_time ?? '').localeCompare(b.kickoff_time ?? ''));
    const add = (teamId, opponentId, side) => {
      const text = `${ctx.teams[opponentId]?.short_name ?? '???'} (${side})`;
      labels[teamId] = labels[teamId] ? `${labels[teamId]}, ${text}` : text;
    };
    for (const f of list) {
      add(f.team_h, f.team_a, 'H');
      add(f.team_a, f.team_h, 'A');
    }
    return labels;
  }

  const describe = (ctx, id, extra = {}) => {
    const info = ctx.players[id] || {};
    return {
      id,
      code: info.code ?? null,
      web_name: info.web_name || `#${id}`,
      position: POSITION[info.element_type] || '',
      team: ctx.teams[info.team]?.short_name || '',
      ...extra
    };
  };

  const candidate = (ctx, id) => {
    const info = ctx.players[id];
    return {
      id,
      element_type: info.element_type,
      team: info.team,
      total_points: info.total_points ?? 0,
      xp: ctx.epByCode[info.code] ?? 0
    };
  };

  function positionTotals(xi, valueOf) {
    return [1, 2, 3, 4].map((type) => {
      const group = xi.filter((p) => p.element_type === type);
      return { position: POSITION[type], count: group.length, value: round(sum(group, valueOf)) };
    });
  }

  // As it stands: the current free agents and everyone's best possible XI
  function nextTeam(ctx) {
    const event = ctx.game.next_event;
    if (!event) return null;
    const statusOf = ctx.status.element_status || [];
    const free = statusOf
      .filter((s) => !s.owner && s.status === 'a' && ctx.players[s.element]?.status !== 'u')
      .map((s) => candidate(ctx, s.element));
    const team = bestXi(pickSquad(free));
    if (!team) return null;

    const managers = ctx.entries
      .map((entry) => {
        const squad = statusOf
          .filter((s) => s.owner === entry.entry_id)
          .map((s) => candidate(ctx, s.element));
        const best = bestXi(squad);
        return best
          ? { entry_id: entry.entry_id, entry_name: entry.entry_name, manager: entry.manager, xp: round(best.xp), formation: best.formation }
          : null;
      })
      .filter(Boolean);

    const labels = opponentLabels(ctx, event);
    const show = (p) =>
      describe(ctx, p.id, {
        xp: round(p.xp),
        opponent_label: labels[p.team] ?? '-',
        news: ctx.players[p.id].news || '',
        status: ctx.players[p.id].status || 'a'
      });
    return {
      event,
      deadline: ctx.events.find((e) => e.id === event)?.deadline_time ?? null,
      formation: team.formation,
      xp: round(team.xp),
      by_position: positionTotals(team.xi, (p) => p.xp),
      xi: team.xi.map(show),
      bench: team.bench.map(show),
      managers,
      league_xp: managers.length ? round(sum(managers, (m) => m.xp) / managers.length) : null,
      // What gets frozen at the deadline
      snapshot: { event, squad: [...team.xi, ...team.bench].map((p) => ({ id: p.id, xp: round(p.xp, 2) })) }
    };
  }

  async function save(leagueId, ctx, next) {
    if (!next || !storeKind()) return false;
    if (!next.deadline || Date.now() >= new Date(next.deadline).getTime()) return false;
    const key = `${leagueId}:${next.event}:${JSON.stringify(next.snapshot.squad)}`;
    if (lastSave.key === key && Date.now() - lastSave.at < SAVE_EVERY_MS) return false;
    await store.put(leagueId, {
      ...next.snapshot,
      deadline: next.deadline,
      saved_at: new Date().toISOString()
    });
    lastSave = { key, at: Date.now() };
    return true;
  }

  // A frozen squad, scored like a manager's team
  async function scoreRow(ctx, row) {
    const live = await client.getEventLive(row.event);
    const elements = live.elements ?? {};
    const finishedByTeam = {};
    const eventFixtures = ctx.fixtures.filter((f) => f.event === row.event);
    for (const f of eventFixtures.length ? eventFixtures : live.fixtures ?? []) {
      const done = f.finished_provisional ?? f.finished ?? false;
      for (const teamId of [f.team_h, f.team_a]) {
        finishedByTeam[teamId] = (finishedByTeam[teamId] ?? true) && done;
      }
    }
    const types = squadTypes(row.squad, ctx.players);
    const squad = row.squad.map((s, index) => {
      const info = ctx.players[s.id];
      // A player FPL no longer lists keeps his place as one who did not play,
      // so the usual autosub rules replace him
      const stats = (info && elements[s.id]?.stats) ?? {};
      return {
        id: s.id,
        element_type: types[index],
        slot: index + 1,
        xp: s.xp,
        minutes: stats.minutes ?? 0,
        points: stats.total_points ?? 0,
        // No fixture that gameweek counts as finished: nothing left to play
        fixture_finished_all: finishedByTeam[info?.team] ?? true
      };
    });
    const xi = squad.filter((p) => p.slot <= 11);
    const bench = squad.filter((p) => p.slot > 11);
    const subs = processor._projectAutosubs(xi, bench);
    const cameOn = new Map(subs.map((s) => [s.out.id, s.in]));
    const final = xi
      .map((p) => cameOn.get(p.id) ?? p)
      .sort((a, b) => a.element_type - b.element_type);
    const off = new Set(subs.map((s) => s.out.id));
    const on = new Set(subs.map((s) => s.in.id));
    const show = (p) =>
      describe(ctx, p.id, {
        position: POSITION[p.element_type],
        xp: round(p.xp),
        points: p.points,
        minutes: p.minutes,
        fixtures_finished: p.fixture_finished_all,
        came_on: on.has(p.id),
        subbed_off: off.has(p.id)
      });
    const count = (type) => final.filter((p) => p.element_type === type).length;
    return {
      event: row.event,
      formation: `${count(2)}-${count(3)}-${count(4)}`,
      xp: round(sum(xi, (p) => p.xp)),
      points: sum(final, (p) => p.points),
      by_position: positionTotals(final, (p) => p.points),
      xi: final.map(show),
      bench: [...bench.filter((p) => !on.has(p.id)), ...xi.filter((p) => off.has(p.id))].map(show)
    };
  }

  // Managers whose history failed are left out: read as 0 points they would be
  // last in the season table
  async function managerPoints(ctx) {
    const loaded = await Promise.all(
      ctx.entries.map((entry) =>
        client
          .getEntryHistory(entry.entry_id)
          .then((data) => ({
            ...entry,
            byEvent: Object.fromEntries((data.history ?? []).map((h) => [h.event, h.points ?? 0]))
          }))
          .catch((e) => {
            console.error(`scout-team history of entry ${entry.entry_id} unavailable:`, e.message);
            return null;
          })
      )
    );
    const managers = loaded.filter(Boolean);
    return { managers, complete: managers.length === loaded.length };
  }

  async function history(leagueId, ctx) {
    const current = ctx.game.current_event ?? 0;
    const rows = (await store.list(leagueId)).filter((row) => row.event <= current);
    if (!rows.length) return { weeks: [], season: null };

    const { managers, complete } = await managerPoints(ctx);
    const weeks = [];
    for (const row of rows) {
      const scored = await scoreRow(ctx, row);
      const done = row.event < current || !!ctx.game.current_event_finished;
      const results = managers
        .filter((m) => m.byEvent[row.event] != null)
        .map((m) => ({ entry_id: m.entry_id, entry_name: m.entry_name, manager: m.manager, points: m.byEvent[row.event] }));
      weeks.push({
        ...scored,
        state: done ? 'done' : 'live',
        managers: results,
        league_points: results.length ? round(sum(results, (m) => m.points) / results.length) : null,
        rank: 1 + results.filter((m) => m.points > scored.points).length
      });
    }

    const settled = weeks.filter((w) => w.state === 'done');
    const season = settled.length
      ? {
          events: settled.map((w) => w.event),
          scout_points: sum(settled, (w) => w.points),
          // Only the weeks a manager has a score for
          managers: managers.map((m) => {
            const played = settled
              .filter((w) => m.byEvent[w.event] != null)
              .map((w) => ({ mine: m.byEvent[w.event], scout: w.points }));
            return {
              entry_id: m.entry_id,
              entry_name: m.entry_name,
              manager: m.manager,
              points: sum(played, (g) => g.mine),
              won: played.filter((g) => g.mine > g.scout).length,
              lost: played.filter((g) => g.mine < g.scout).length,
              drawn: played.filter((g) => g.mine === g.scout).length,
              diff: sum(played, (g) => g.mine - g.scout)
            };
          })
        }
      : null;
    return { weeks: weeks.reverse(), season, error: !complete };
  }

  return {
    async getView(leagueId) {
      const ctx = await context(leagueId);
      const next = nextTeam(ctx);
      await save(leagueId, ctx, next).catch((e) => console.error('scout-team could not save:', e.message));
      const past = await history(leagueId, ctx).catch((e) => {
        console.error('scout-team history unavailable:', e.message);
        return { weeks: [], season: null, error: true };
      });
      const { snapshot, ...shown } = next || {};
      return {
        current_event: ctx.game.current_event ?? 0,
        next: next ? shown : null,
        history: past.weeks,
        season: past.season,
        history_error: !!past.error,
        stored: !!storeKind()
      };
    },

    // For the scheduler: keeps the saved squad fresh up to the deadline even
    // when nobody opens the tab
    async saveSnapshot(leagueId) {
      const ctx = await context(leagueId);
      const next = nextTeam(ctx);
      const saved = await save(leagueId, ctx, next);
      return { event: next?.event ?? null, saved };
    }
  };
}
