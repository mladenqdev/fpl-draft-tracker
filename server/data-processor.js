/**
 * League Data Processor
 * Processes league data for display and analysis
 * Note: Response keys use snake_case to match frontend expectations
 */
import { createPlayerMatcher } from "./api-client.js";

// Jersey-fallback colors keyed by team short_name - stable across seasons,
// unlike numeric team ids which reshuffle alphabetically every year.
// Add newly promoted clubs here as they come up.
const TEAM_COLORS = {
  ARS: "#e30613",
  AVL: "#670e36",
  BOU: "#da291c",
  BRE: "#e30613",
  BHA: "#0057b8",
  BUR: "#6c1d45",
  CHE: "#034694",
  COV: "#59b4e5",
  CRY: "#1b458f",
  EVE: "#003399",
  FUL: "#000000",
  HUL: "#f5a12d",
  IPS: "#003090",
  LEE: "#ffffff",
  LEI: "#003090",
  LIV: "#c8102e",
  MCI: "#6cabdd",
  MUN: "#da291c",
  NEW: "#241f20",
  NFO: "#e53233",
  SOU: "#d71920",
  SUN: "#e2231a",
  TOT: "#132257",
  WHU: "#7a263a",
  WOL: "#fdb913",
};

const LAST_GAMEWEEK = 38;

// [element id, stats] pairs. FPL sends the live players as a list or as an
// object keyed by id.
function liveStats(liveData) {
  const elements = liveData.elements ?? {};
  return Array.isArray(elements)
    ? elements.map((e) => [e.id, e.stats ?? {}])
    : Object.entries(elements).map(([id, e]) => [parseInt(id), e.stats ?? {}]);
}

export class LeagueDataProcessor {
  constructor(client) {
    this.client = client;
  }

  async getLeagueStandings(leagueId) {
    const leagueData = await this.client.getLeagueDetails(leagueId);
    const standings = leagueData.standings ?? [];
    const leagueEntries = leagueData.league_entries ?? [];

    // Create entry lookup
    const entryLookup = Object.fromEntries(leagueEntries.map((e) => [e.id, e]));

    const processed = standings.map((standing, idx) => {
      const entryId = standing.league_entry;
      const entryInfo = entryLookup[entryId] ?? {};

      const lastRank = standing.last_rank ?? idx + 1;
      const currentRank = standing.rank ?? idx + 1;

      let movement;
      if (lastRank > currentRank) movement = "up";
      else if (lastRank < currentRank) movement = "down";
      else movement = "same";

      return {
        rank: currentRank,
        movement,
        entry_id: entryInfo.entry_id ?? entryId,
        entry_name: entryInfo.entry_name ?? "Unknown",
        player_name: `${entryInfo.player_first_name ?? ""} ${
          entryInfo.player_last_name ?? ""
        }`.trim(),
        short_name: entryInfo.short_name ?? "",
        gw_points: standing.event_total ?? 0,
        total_points: standing.total ?? 0,
        matches_won: standing.matches_won ?? 0,
        matches_drawn: standing.matches_drawn ?? 0,
        matches_lost: standing.matches_lost ?? 0,
        points_for: standing.points_for ?? 0,
        points_against: standing.points_against ?? 0,
      };
    });

    return processed.sort((a, b) => a.rank - b.rank);
  }

  // Everybody's points per gameweek, or an error. Cash is settled from the
  // ranks and the race chart names a leader: without one of the managers the
  // others would move up, so a partial answer is refused instead of returned
  // (and cached).
  async _loadEntryHistories(leagueId) {
    const leagueData = await this.client.getLeagueDetails(leagueId);
    const entries = (leagueData.league_entries ?? []).filter((e) => e.entry_id);
    return Promise.all(
      entries.map(async (entry, idx) => {
        let data;
        try {
          data = await this.client.getEntryHistory(entry.entry_id);
        } catch (e) {
          console.error(
            `Error fetching history for entry ${entry.entry_id}:`,
            e.message
          );
          throw new Error(
            "Could not load every manager's points from FPL. Try again in a minute."
          );
        }
        return {
          entryId: entry.entry_id,
          entryName: entry.entry_name ?? "Unknown",
          playerName: `${entry.player_first_name ?? ""} ${
            entry.player_last_name ?? ""
          }`.trim(),
          colorIndex: idx,
          historyData: data.history ?? [],
        };
      })
    );
  }

  async getMonthlyPoints(leagueId) {
    // Read before the histories: a gameweek finalized in between is then
    // still open in this table, never settled from points loaded too early
    const gameweekState = await this.client.getGameweekState();
    const gwDates = await this.client.getGameweekDates();
    const entryHistories = await this._loadEntryHistories(leagueId);
    return this._monthlyTable(entryHistories, gwDates, gameweekState);
  }

  _monthlyTable(entryHistories, gwDates, { current_gw: currentGw, finished }) {
    // Calculate total GWs per month and played GWs per month. The current GW
    // counts as played only once FPL finalizes it (bonus + autosubs).
    // current_event flips at the deadline, so without this check the live GW
    // would complete its month early and settle cash mid-play.
    const monthGwTotals = {};
    const monthGwPlayed = {};

    for (const [gwIdStr, info] of Object.entries(gwDates)) {
      const gwId = parseInt(gwIdStr);
      const monthKey = `${info.year}-${String(info.monthNum).padStart(2, "0")}`;

      monthGwTotals[monthKey] = (monthGwTotals[monthKey] ?? 0) + 1;
      if (gwId < currentGw || (gwId === currentGw && finished)) {
        monthGwPlayed[monthKey] = (monthGwPlayed[monthKey] ?? 0) + 1;
      }
    }

    // Initialize monthly data structure
    const monthlyData = {};

    // Process all fetched histories
    for (const result of entryHistories) {
      const { entryId, entryName, playerName, historyData } = result;

      for (const gwData of historyData) {
        const gw = gwData.event;
        const points = gwData.points ?? 0;

        if (gw && gwDates[gw]) {
          const monthInfo = gwDates[gw];
          const monthKey = `${monthInfo.year}-${String(
            monthInfo.monthNum
          ).padStart(2, "0")}`;
          const monthName = `${monthInfo.month} ${monthInfo.year}`;

          if (!monthlyData[monthKey]) {
            monthlyData[monthKey] = {
              month_name: monthName,
              month_key: monthKey,
              entries: {},
            };
          }

          if (!monthlyData[monthKey].entries[entryId]) {
            monthlyData[monthKey].entries[entryId] = {
              entry_id: entryId,
              entry_name: entryName,
              player_name: playerName,
              total_points: 0,
              gameweeks: [],
            };
          }

          monthlyData[monthKey].entries[entryId].total_points += points;
          monthlyData[monthKey].entries[entryId].gameweeks.push({ gw, points });
        }
      }
    }

    // Process and sort monthly data
    const result = Object.keys(monthlyData)
      .sort()
      .map((monthKey) => {
        const monthInfo = monthlyData[monthKey];
        const entriesList = Object.values(monthInfo.entries);
        // Ties go to whoever scored more in the month's last GW, then the one
        // before it, and so on.
        const gwPointsDesc = (e) =>
          [...e.gameweeks].sort((x, y) => y.gw - x.gw).map((g) => g.points);
        const entriesSorted = entriesList.sort((a, b) => {
          if (b.total_points !== a.total_points) {
            return b.total_points - a.total_points;
          }
          const pa = gwPointsDesc(a);
          const pb = gwPointsDesc(b);
          for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
            const diff = (pb[i] ?? 0) - (pa[i] ?? 0);
            if (diff) return diff;
          }
          return 0;
        });

        // Add rank
        entriesSorted.forEach((entry, idx) => {
          entry.rank = idx + 1;
        });

        return {
          month_name: monthInfo.month_name,
          month_key: monthKey,
          entries: entriesSorted,
          winner: entriesSorted[0] ?? null,
          total_gws: monthGwTotals[monthKey] ?? 0,
          played_gws: monthGwPlayed[monthKey] ?? 0,
        };
      });

    return result;
  }

  async getLeagueInfo(leagueId) {
    const leagueData = await this.client.getLeagueDetails(leagueId);
    const leagueInfo = leagueData.league ?? {};
    return {
      name: leagueInfo.name ?? "Unknown League",
      id: leagueId,
    };
  }

  async getSeasonStory(leagueId) {
    const gameweekState = await this.client.getGameweekState();
    const { current_gw: currentGw, finished } = gameweekState;
    const gws = Array.from({ length: currentGw }, (_, i) => i + 1);
    const gwDates = await this.client.getGameweekDates();
    const entryHistories = await this._loadEntryHistories(leagueId);

    // The race follows the gameweek being played, the records wait for its
    // final points: from the deadline on FPL has it with 0 or partial ones
    const settledGws = finished ? gws : gws.slice(0, -1);

    const hasScore = new Set();
    const series = entryHistories.map((r) => {
      const pointsByGw = {};
      for (const gwData of r.historyData) {
        if (!gwData.event) continue;
        pointsByGw[gwData.event] = gwData.points ?? 0;
        hasScore.add(`${r.entryId}:${gwData.event}`);
      }

      const gwPoints = gws.map((gw) => pointsByGw[gw] ?? 0);
      const cumulative = [];
      let running = 0;
      for (const points of gwPoints) {
        running += points;
        cumulative.push(running);
      }

      return {
        entry_id: r.entryId,
        entry_name: r.entryName,
        manager: r.playerName,
        color_index: r.colorIndex,
        gw_points: gwPoints,
        cumulative,
      };
    });

    // ---- Records ----
    let highestGw = null;
    let lowestGw = null;
    for (const s of series) {
      settledGws.forEach((gw, i) => {
        // The weeks before a manager joined are nobody's lowest
        if (!hasScore.has(`${s.entry_id}:${gw}`)) return;
        const points = s.gw_points[i];
        if (!highestGw || points > highestGw.points) {
          highestGw = { ...this._storyEntryRef(s), gw, points };
        }
        if (!lowestGw || points < lowestGw.points) {
          lowestGw = { ...this._storyEntryRef(s), gw, points };
        }
      });
    }

    // Weeks at #1 (cumulative leader; ties shared) + biggest lead
    const topCounts = {};
    series.forEach((s) => (topCounts[s.entry_id] = 0));
    let biggestLead = null;
    settledGws.forEach((gw, i) => {
      const totals = series.map((s) => s.cumulative[i]).sort((a, b) => b - a);
      const max = totals[0];
      const gap = totals.length > 1 ? max - totals[1] : 0;
      for (const s of series) {
        if (s.cumulative[i] === max) topCounts[s.entry_id] += 1;
      }
      const leader = series.find((s) => s.cumulative[i] === max);
      if (leader && (!biggestLead || gap > biggestLead.gap)) {
        biggestLead = { ...this._storyEntryRef(leader), gw, gap };
      }
    });
    const weeksAtTop = series
      .map((s) => ({ ...this._storyEntryRef(s), count: topCounts[s.entry_id] }))
      .sort((a, b) => b.count - a.count);

    // Longest streak of GW wins (strict winner; a tie breaks every streak)
    let longestStreak = null;
    const streaks = {};
    series.forEach((s) => (streaks[s.entry_id] = 0));
    settledGws.forEach((gw, i) => {
      const best = Math.max(...series.map((s) => s.gw_points[i]));
      const winners = series.filter((s) => s.gw_points[i] === best);
      for (const s of series) {
        if (winners.length === 1 && winners[0] === s) {
          streaks[s.entry_id] += 1;
          if (!longestStreak || streaks[s.entry_id] > longestStreak.length) {
            longestStreak = {
              ...this._storyEntryRef(s),
              length: streaks[s.entry_id],
              start_gw: gw - streaks[s.entry_id] + 1,
              end_gw: gw,
            };
          }
        } else {
          streaks[s.entry_id] = 0;
        }
      }
    });

    // Best month (reuses the monthly breakdown)
    let bestMonth = null;
    const settledHistories = entryHistories.map((r) => ({
      ...r,
      historyData: r.historyData.filter((g) => settledGws.includes(g.event)),
    }));
    for (const month of this._monthlyTable(settledHistories, gwDates, gameweekState)) {
      if (!bestMonth || month.winner.total_points > bestMonth.points) {
        bestMonth = {
          entry_id: month.winner.entry_id,
          entry_name: month.winner.entry_name,
          manager: month.winner.player_name,
          month_name: month.month_name,
          points: month.winner.total_points,
        };
      }
    }

    return {
      current_gw: currentGw,
      gws,
      series,
      records: {
        highest_gw: highestGw,
        lowest_gw: lowestGw,
        weeks_at_top: weeksAtTop,
        longest_streak: longestStreak,
        biggest_lead: biggestLead,
        best_month: bestMonth,
      },
    };
  }

  _storyEntryRef(s) {
    return {
      entry_id: s.entry_id,
      entry_name: s.entry_name,
      manager: s.manager,
    };
  }

  async getDraftRecap(leagueId) {
    const [choicesData, leagueData, playersMap, teamsMap, currentGw] =
      await Promise.all([
        this.client.getDraftChoices(leagueId),
        this.client.getLeagueDetails(leagueId),
        this.client.getPlayersMap(),
        this.client.getTeamsMap(),
        this.client.getCurrentGameweek(),
      ]);

    // Steal/bust verdicts need a decent sample - unlock at mid-season
    const HINDSIGHT_MIN_GW = 19;
    const hindsightAvailable = currentGw >= HINDSIGHT_MIN_GW;

    // Copy before sorting - cached data is shared (useClones: false).
    // "index" is the overall pick number (1..45); "pick" is within-round.
    const choices = [...(choicesData.choices ?? [])].sort(
      (a, b) => a.index - b.index
    );

    const entryLookup = {};
    for (const entry of leagueData.league_entries ?? []) {
      if (entry.entry_id) {
        entryLookup[entry.entry_id] = {
          entry_name: entry.entry_name ?? "",
          manager: `${entry.player_first_name ?? ""} ${
            entry.player_last_name ?? ""
          }`.trim(),
        };
      }
    }

    // Rank drafted players by their season total (1 = best drafted player)
    const draftedIds = [...new Set(choices.map((c) => c.element))];
    const rankById = {};
    draftedIds
      .map((id) => ({ id, points: playersMap[id]?.total_points ?? 0 }))
      .sort((a, b) => b.points - a.points)
      .forEach((p, idx) => {
        rankById[p.id] = idx + 1;
      });

    const picks = choices.map((choice) => {
      const playerInfo = playersMap[choice.element] ?? {};
      const entryInfo = entryLookup[choice.entry] ?? {
        entry_name: choice.entry_name ?? "",
        manager: `${choice.player_first_name ?? ""} ${
          choice.player_last_name ?? ""
        }`.trim(),
      };
      const pointsRank = rankById[choice.element] ?? draftedIds.length;

      return {
        pick: choice.index,
        round: choice.round,
        entry_id: choice.entry,
        entry_name: entryInfo.entry_name,
        manager: entryInfo.manager,
        element: choice.element,
        name: playerInfo.web_name ?? "Unknown",
        position: this._getPositionName(playerInfo.element_type),
        team: teamsMap[playerInfo.team]?.short_name ?? "",
        season_points: playerInfo.total_points ?? 0,
        points_rank: pointsRank,
        value: choice.index - pointsRank,
        was_auto: choice.was_auto ?? false,
        is_steal: false,
        is_bust: false,
      };
    });

    let steals = [];
    let busts = [];
    if (hindsightAvailable) {
      const byValueDesc = [...picks].sort((a, b) => b.value - a.value);
      steals = byValueDesc.filter((p) => p.value > 0).slice(0, 3);
      busts = byValueDesc
        .filter((p) => p.value < 0)
        .slice(-3)
        .reverse();
      steals.forEach((p) => (p.is_steal = true));
      busts.forEach((p) => (p.is_bust = true));
    }

    // Per-manager summary, in draft order (round 1 pick order)
    const managerOrder = [];
    const managers = {};
    for (const pick of picks) {
      if (!managers[pick.entry_id]) {
        managerOrder.push(pick.entry_id);
        managers[pick.entry_id] = {
          entry_id: pick.entry_id,
          entry_name: pick.entry_name,
          manager: pick.manager,
          draft_position: managerOrder.length,
          total_drafted_points: 0,
          auto_picks: 0,
        };
      }
      const m = managers[pick.entry_id];
      m.total_drafted_points += pick.season_points;
      if (pick.was_auto) m.auto_picks += 1;
    }

    const managersList = managerOrder.map((entryId) => managers[entryId]);

    // Board grouped by round
    const roundsMap = {};
    for (const pick of picks) {
      if (!roundsMap[pick.round]) roundsMap[pick.round] = [];
      roundsMap[pick.round].push(pick);
    }
    const rounds = Object.keys(roundsMap)
      .map(Number)
      .sort((a, b) => a - b)
      .map((round) => ({ round, picks: roundsMap[round] }));

    return {
      league_id: leagueId,
      current_gw: currentGw,
      hindsight_available: hindsightAvailable,
      hindsight_from_gw: HINDSIGHT_MIN_GW,
      managers: managersList,
      steals,
      busts,
      rounds,
    };
  }

  async getTransactionsAnalysis(leagueId) {
    const [transactionsData, leagueData, playersMap, teamsMap, currentGw] =
      await Promise.all([
        this.client.getTransactions(leagueId),
        this.client.getLeagueDetails(leagueId),
        this.client.getPlayersMap(),
        this.client.getTeamsMap(),
        this.client.getCurrentGameweek(),
      ]);

    const seasonPointsMap = await this._buildSeasonPointsMap(currentGw);

    const entryLookup = {};
    for (const entry of leagueData.league_entries ?? []) {
      if (entry.entry_id) {
        entryLookup[entry.entry_id] = {
          entry_name: entry.entry_name ?? "Unknown",
          manager: `${entry.player_first_name ?? ""} ${
            entry.player_last_name ?? ""
          }`.trim(),
        };
      }
    }

    const playerRef = (id) => {
      const info = playersMap[id] ?? {};
      return {
        id,
        name: info.web_name ?? "Unknown",
        position: this._getPositionName(info.element_type),
        team: teamsMap[info.team]?.short_name ?? "",
      };
    };

    // Sum of a player's points over [fromGw, toGw], clamped to played GWs
    const sumPoints = (playerId, fromGw, toGw) => {
      let total = 0;
      const start = Math.max(1, fromGw);
      const end = Math.min(currentGw, toGw);
      for (let gw = start; gw <= end; gw++) {
        total += seasonPointsMap[gw]?.[playerId] ?? 0;
      }
      return total;
    };

    // Copy before sorting - cached data is shared (useClones: false)
    const transactions = [...(transactionsData.transactions ?? [])];

    // Chronological accepted transactions for the hindsight windows
    const accepted = transactions
      .filter((t) => t.result === "a")
      .sort((a, b) => a.event - b.event || a.added.localeCompare(b.added));

    // Ownership window: [pickup GW, GW before the same entry drops the player],
    // else to the end of season. Same-GW pickup+drop = empty window (net 0).
    const hindsight = accepted.map((t, idx) => {
      let endGw = currentGw;
      for (let j = idx + 1; j < accepted.length; j++) {
        const later = accepted[j];
        if (later.entry === t.entry && later.element_out === t.element_in) {
          endGw = later.event - 1;
          break;
        }
      }

      const pointsIn =
        endGw >= t.event ? sumPoints(t.element_in, t.event, endGw) : 0;
      const pointsOut =
        endGw >= t.event ? sumPoints(t.element_out, t.event, endGw) : 0;

      return {
        transaction_id: t.id,
        entry_id: t.entry,
        ...entryLookup[t.entry],
        gw: t.event,
        kind: t.kind,
        player_in: playerRef(t.element_in),
        player_out: playerRef(t.element_out),
        start_gw: t.event,
        end_gw: endGw,
        points_in: pointsIn,
        points_out: pointsOut,
        net_gain: pointsIn - pointsOut,
        points_after_drop: sumPoints(t.element_out, t.event, currentGw),
      };
    });

    const netGainById = Object.fromEntries(
      hindsight.map((h) => [h.transaction_id, h.net_gain])
    );

    const bestPickups = [...hindsight]
      .sort((a, b) => b.net_gain - a.net_gain)
      .slice(0, 5);
    const worstDrops = [...hindsight]
      .sort((a, b) => b.points_after_drop - a.points_after_drop)
      .slice(0, 5);

    // Per-manager aggregates
    const managers = {};
    for (const entryId of Object.keys(entryLookup)) {
      managers[entryId] = {
        entry_id: parseInt(entryId),
        ...entryLookup[entryId],
        total_moves: 0,
        accepted: 0,
        denied: 0,
        waivers: 0,
        waivers_accepted: 0,
        waiver_success_rate: null,
        busiest_gw: null,
        busiest_gw_count: 0,
        total_net_gain: 0,
        gw_counts: {},
      };
    }

    for (const t of transactions) {
      const m = managers[t.entry];
      if (!m) continue;
      m.total_moves += 1;
      if (t.result === "a") m.accepted += 1;
      else m.denied += 1;
      if (t.kind === "w") {
        m.waivers += 1;
        if (t.result === "a") m.waivers_accepted += 1;
      }
      m.gw_counts[t.event] = (m.gw_counts[t.event] ?? 0) + 1;
    }
    for (const h of hindsight) {
      const m = managers[h.entry_id];
      if (m) m.total_net_gain += h.net_gain;
    }

    const managersList = Object.values(managers)
      .map((m) => {
        m.waiver_success_rate =
          m.waivers > 0
            ? Math.round((m.waivers_accepted / m.waivers) * 100)
            : null;
        for (const [gw, count] of Object.entries(m.gw_counts)) {
          if (
            count > m.busiest_gw_count ||
            (count === m.busiest_gw_count && parseInt(gw) < m.busiest_gw)
          ) {
            m.busiest_gw = parseInt(gw);
            m.busiest_gw_count = count;
          }
        }
        delete m.gw_counts;
        return m;
      })
      .sort((a, b) => b.total_moves - a.total_moves);

    // Feed: newest first
    const feed = [...transactions]
      .sort((a, b) => b.added.localeCompare(a.added))
      .map((t) => ({
        id: t.id,
        gw: t.event,
        added: t.added,
        entry_id: t.entry,
        ...entryLookup[t.entry],
        kind: t.kind,
        kind_label: t.kind === "w" ? "Waiver" : "Free Agent",
        result: t.result,
        accepted: t.result === "a",
        player_in: playerRef(t.element_in),
        player_out: playerRef(t.element_out),
        net_gain: t.result === "a" ? netGainById[t.id] ?? null : null,
      }));

    return {
      current_gw: currentGw,
      managers: managersList,
      best_pickups: bestPickups,
      worst_drops: worstDrops,
      feed,
    };
  }

  /**
   * Builds a lookup of gw -> playerId -> points for all played gameweeks
   * (one live-event request per gameweek, fetched in parallel). Rejects when
   * a gameweek fails: counted as 0 points it would give wrong totals, which
   * the routes keep for hours.
   */
  async _buildSeasonPointsMap(currentGw) {
    const gwRange = Array.from({ length: currentGw }, (_, i) => i + 1);
    const pointsByGw = await Promise.all(
      gwRange.map(async (gw) => {
        try {
          const live = liveStats(await this.client.getEventLive(gw));
          return [
            gw,
            Object.fromEntries(live.map(([id, s]) => [id, s.total_points ?? 0])),
          ];
        } catch (e) {
          console.error(`Error fetching live data for GW ${gw}:`, e.message);
          throw new Error(
            `Could not load the points of gameweek ${gw} from FPL. Try again in a minute.`
          );
        }
      })
    );
    return Object.fromEntries(pointsByGw);
  }

  async getBenchPoints(leagueId) {
    const leagueData = await this.client.getLeagueDetails(leagueId);
    const leagueEntries = leagueData.league_entries ?? [];
    const currentGw = await this.client.getCurrentGameweek();
    const playersMap = await this.client.getPlayersMap();

    const gwRange = Array.from({ length: currentGw }, (_, i) => i + 1);
    const liveDataCache = await this._buildSeasonPointsMap(currentGw);

    const getPlayerPoints = (playerId, gw) => {
      return liveDataCache[gw]?.[playerId] ?? 0;
    };

    // Fetch all entry events in parallel
    // Structure: For each entry, fetch all gameweeks in parallel
    const validEntries = leagueEntries.filter((e) => e.entry_id);

    const entryPromises = validEntries.map((entry) => {
      const entryId = entry.entry_id;
      const entryName = entry.entry_name ?? "Unknown";
      const playerName = `${entry.player_first_name ?? ""} ${
        entry.player_last_name ?? ""
      }`.trim();

      // Fetch all gameweeks for this entry in parallel
      const gwPromises = gwRange.map((gw) =>
        this.client
          .getEntryEvent(entryId, gw)
          .then((eventData) => ({
            gw,
            picks: eventData.picks ?? [],
            success: true,
          }))
          .catch((e) => {
            // No lineup that week: he joined the league later
            if (e.response?.status === 404) {
              return { gw, picks: [], success: false };
            }
            console.error(
              `Error fetching GW ${gw} for entry ${entryId}:`,
              e.message
            );
            throw new Error(
              `Could not load the lineups of gameweek ${gw} from FPL. Try again in a minute.`
            );
          })
      );

      return Promise.all(gwPromises).then((gwResults) => ({
        entryId,
        entryName,
        playerName,
        gwResults,
      }));
    });

    const entryResults = await Promise.all(entryPromises);

    // Process all the fetched data
    const results = [];

    for (const { entryId, entryName, playerName, gwResults } of entryResults) {
      const entryData = {
        entry_id: entryId,
        entry_name: entryName,
        player_name: playerName,
        total_bench_points: 0,
        gameweeks: [],
        worst_gw: null,
        worst_gw_points: 0,
      };

      for (const gwResult of gwResults) {
        if (!gwResult.success) continue;

        const { gw, picks } = gwResult;
        let gwBenchPoints = 0;
        const benchPlayers = [];

        for (const pick of picks) {
          const position = pick.position ?? 0;
          // Positions 12-15 are bench
          if (position >= 12) {
            const playerId = pick.element;
            const points = getPlayerPoints(playerId, gw);
            const playerInfo = playersMap[playerId] ?? {};
            const playerNameDisplay =
              playerInfo.web_name ?? `Player ${playerId}`;

            gwBenchPoints += points;
            benchPlayers.push({ name: playerNameDisplay, points });
          }
        }

        entryData.total_bench_points += gwBenchPoints;
        entryData.gameweeks.push({
          gw,
          bench_points: gwBenchPoints,
          players: benchPlayers,
        });

        if (gwBenchPoints > entryData.worst_gw_points) {
          entryData.worst_gw_points = gwBenchPoints;
          entryData.worst_gw = gw;
        }
      }

      // Calculate average
      const playedGws = entryData.gameweeks.length;
      entryData.avg_bench_points =
        playedGws > 0
          ? Math.round((entryData.total_bench_points / playedGws) * 10) / 10
          : 0;

      results.push(entryData);
    }

    // Sort by total bench points (most wasted first)
    results.sort((a, b) => b.total_bench_points - a.total_bench_points);

    // Add rank
    results.forEach((entry, idx) => {
      entry.rank = idx + 1;
    });

    return {
      current_gw: currentGw,
      entries: results,
    };
  }

  async getInFormPlayers(numGws = 5, topN = 10) {
    const currentGw = await this.client.getCurrentGameweek();
    const playersMap = await this.client.getPlayersMap();
    const teamsMap = await this.client.getTeamsMap();

    // Determine GW range
    const startGw = Math.max(1, currentGw - numGws + 1);
    const gwRange = Array.from(
      { length: currentGw - startGw + 1 },
      (_, i) => startGw + i
    );

    // Collect points for each player
    const playerPoints = {};

    for (const gw of gwRange) {
      try {
        const liveData = await this.client.getEventLive(gw);
        for (const [playerId, stats] of liveStats(liveData)) {
          const points = stats.total_points ?? 0;

          if (!playerPoints[playerId]) {
            playerPoints[playerId] = { gwPoints: {}, total: 0 };
          }

          playerPoints[playerId].gwPoints[gw] = points;
          playerPoints[playerId].total += points;
        }
      } catch (e) {
        console.error(`Error fetching live data for GW ${gw}:`, e.message);
      }
    }

    // Build result list
    const results = Object.entries(playerPoints).map(([playerIdStr, data]) => {
      const playerId = parseInt(playerIdStr);
      const playerInfo = playersMap[playerId] ?? {};
      const teamInfo = teamsMap[playerInfo.team] ?? {};

      const gwBreakdown = gwRange.map((gw) => ({
        gw,
        points: data.gwPoints[gw] ?? 0,
      }));

      return {
        player_id: playerId,
        code: playerInfo.code ?? null,
        name: playerInfo.web_name ?? `Player ${playerId}`,
        full_name: `${playerInfo.first_name ?? ""} ${
          playerInfo.second_name ?? ""
        }`.trim(),
        team: teamInfo.short_name ?? "",
        position: this._getPositionName(playerInfo.element_type ?? 0),
        total_points: data.total,
        gameweeks: gwBreakdown,
      };
    });

    // Sort and take top N
    const topResults = results
      .sort((a, b) => b.total_points - a.total_points)
      .slice(0, topN);

    // Add rank
    topResults.forEach((player, idx) => {
      player.rank = idx + 1;
    });

    return {
      current_gw: currentGw,
      gw_range: gwRange,
      players: topResults,
    };
  }

  _getPositionName(elementType) {
    const positions = { 1: "GK", 2: "DEF", 3: "MID", 4: "FWD" };
    return positions[elementType] ?? "";
  }

  // Lists built from the main game carry its element ids, which are not the
  // Draft ones; the permanent player code is what both share
  async getPlayerCardByCode(code) {
    const players = await this.client.getPlayersMap();
    const match = Object.values(players).find((p) => p.code === code);
    return match ? this.getPlayerCard(match.id) : null;
  }

  // One player's card: next fixtures with difficulty, season numbers from
  // the match log and the last few matches. Draft element ids.
  async getPlayerCard(elementId) {
    const [players, teamsMap] = await Promise.all([
      this.client.getPlayersMap(),
      this.client.getTeamsMap(),
    ]);
    const info = players[elementId];
    if (!info) return null;

    const [summary, epByCode] = await Promise.all([
      this.client.getElementSummary(elementId),
      this.client.getEpNextByCode().catch((e) => {
        console.error("Error fetching FPL expected points:", e.message);
        return {};
      }),
    ]);

    const fixtures = (summary.fixtures ?? [])
      .filter((f) => f.event && !f.started && !f.finished)
      .sort((a, b) => (a.kickoff_time ?? "").localeCompare(b.kickoff_time ?? ""))
      .slice(0, 5)
      .map((f) => ({
        event: f.event,
        opponent: teamsMap[f.opponent]?.short_name ?? "???",
        is_home: !!f.is_home,
        difficulty: f.difficulty ?? 3,
      }));

    // The match log has a row per team fixture, played in or not
    const log = [...(summary.history ?? [])].sort((a, b) => a.event - b.event || a.id - b.id);
    const played = log.filter((m) => (m.minutes ?? 0) > 0);
    const sum = (key) => log.reduce((total, m) => total + (parseFloat(m[key]) || 0), 0);
    const round = (value, digits = 2) => {
      const factor = 10 ** digits;
      return Math.round(value * factor) / factor;
    };
    const minutes = sum("minutes");
    const totals = {
      goals: sum("goals_scored"),
      assists: sum("assists"),
      clean_sheets: sum("clean_sheets"),
      saves: sum("saves"),
      bonus: sum("bonus"),
      points: sum("total_points"),
      xg: sum("expected_goals"),
      xa: sum("expected_assists"),
      xgi: sum("expected_goal_involvements"),
      xgc: sum("expected_goals_conceded"),
      defcon: sum("defensive_contribution"),
    };
    const rated = ["xg", "xa", "xgi", "xgc", "defcon", "saves", "points"];
    const perGame = {};
    const per90 = {};
    for (const key of rated) {
      perGame[key] = played.length ? round(totals[key] / played.length) : 0;
      per90[key] = minutes ? round((totals[key] / minutes) * 90) : 0;
    }
    // Defensive contributions score 2 points from 10 in a match for
    // defenders and from 12 for midfielders and forwards
    const defconTarget = { 2: 10, 3: 12, 4: 12 }[info.element_type] ?? null;

    return {
      id: info.id,
      code: info.code ?? null,
      web_name: info.web_name ?? "",
      full_name: `${info.first_name ?? ""} ${info.second_name ?? ""}`.trim(),
      position: this._getPositionName(info.element_type),
      team: teamsMap[info.team]?.short_name ?? "",
      team_name: teamsMap[info.team]?.name ?? "",
      status: info.status ?? "a",
      news: info.news ?? "",
      chance_of_playing: info.chance_of_playing_next_round ?? null,
      form: parseFloat(info.form) || 0,
      ep_next: epByCode[info.code] ?? null,
      fixtures,
      season: {
        team_games: log.length,
        appearances: played.length,
        starts: sum("starts"),
        minutes,
        minutes_per_game: played.length ? Math.round(minutes / played.length) : 0,
        goals: totals.goals,
        assists: totals.assists,
        clean_sheets: totals.clean_sheets,
        saves: totals.saves,
        bonus: totals.bonus,
        points: totals.points,
        xg: round(totals.xg),
        xa: round(totals.xa),
        xgi: round(totals.xgi),
        xgc: round(totals.xgc),
        defcon: totals.defcon,
        defcon_target: defconTarget,
        defcon_hits: defconTarget
          ? played.filter((m) => (m.defensive_contribution ?? 0) >= defconTarget).length
          : null,
        per_game: perGame,
        per_90: per90,
      },
      recent: log
        .slice(-5)
        .reverse()
        .map((m) => ({
          event: m.event,
          detail: m.detail ?? "",
          minutes: m.minutes ?? 0,
          points: m.total_points ?? 0,
          goals: m.goals_scored ?? 0,
          assists: m.assists ?? 0,
        })),
    };
  }

  async getFixtureDifficulty(numGws = 3) {
    const currentGw = await this.client.getCurrentGameweek();
    const teamsMap = await this.client.getTeamsMap();
    const fixtures = await this.client.getFixtures();

    const upcomingGws = Array.from(
      { length: numGws },
      (_, i) => currentGw + 1 + i
    ).filter((gw) => gw <= LAST_GAMEWEEK);

    // Build team fixtures
    const teamFixtures = {};
    for (const [teamId, teamInfo] of Object.entries(teamsMap)) {
      teamFixtures[teamId] = { team: teamInfo, fixtures: [] };
    }

    for (const fixture of fixtures) {
      const gw = fixture.event;
      if (!upcomingGws.includes(gw)) continue;

      const homeTeam = fixture.team_h;
      const awayTeam = fixture.team_a;
      const homeDiff = fixture.team_h_difficulty ?? 3;
      const awayDiff = fixture.team_a_difficulty ?? 3;

      // Add for home team
      if (teamFixtures[homeTeam]) {
        const awayTeamInfo = teamsMap[awayTeam] ?? {};
        teamFixtures[homeTeam].fixtures.push({
          gw,
          opponent: awayTeamInfo.short_name ?? "???",
          opponent_full: awayTeamInfo.name ?? "Unknown",
          is_home: true,
          difficulty: homeDiff,
        });
      }

      // Add for away team
      if (teamFixtures[awayTeam]) {
        const homeTeamInfo = teamsMap[homeTeam] ?? {};
        teamFixtures[awayTeam].fixtures.push({
          gw,
          opponent: homeTeamInfo.short_name ?? "???",
          opponent_full: homeTeamInfo.name ?? "Unknown",
          is_home: false,
          difficulty: awayDiff,
        });
      }
    }

    // Calculate average difficulty
    const results = Object.entries(teamFixtures).map(([teamId, data]) => {
      const fixturesList = data.fixtures.sort((a, b) => a.gw - b.gw);
      const avgDiff =
        fixturesList.length > 0
          ? fixturesList.reduce((sum, f) => sum + f.difficulty, 0) /
            fixturesList.length
          : 3;

      return {
        team_id: parseInt(teamId),
        team_name: data.team.name ?? "Unknown",
        team_short: data.team.short_name ?? "???",
        fixtures: fixturesList,
        avg_difficulty: Math.round(avgDiff * 100) / 100,
      };
    });

    // Sort by average difficulty (easiest first)
    results.sort((a, b) => a.avg_difficulty - b.avg_difficulty);

    // Add rank
    results.forEach((team, idx) => {
      team.rank = idx + 1;
    });

    return {
      current_gw: currentGw,
      upcoming_gws: upcomingGws,
      teams: results,
    };
  }

  async getPredictions(leagueId) {
    const leagueData = await this.client.getLeagueDetails(leagueId);
    const leagueEntries = leagueData.league_entries ?? [];
    const currentGw = await this.client.getCurrentGameweek();
    const nextGw = currentGw + 1;

    const draftPlayers = await this.client.getPlayersMap();
    const teamsMap = await this.client.getTeamsMap();

    // Get expected points from main FPL API
    let fplEpMap = {};
    try {
      fplEpMap = await this.client.getExpectedPointsMap();
    } catch (e) {
      console.error("Error fetching FPL expected points:", e.message);
    }

    const xpOf = createPlayerMatcher(
      Object.values(fplEpMap).map((p) => ({ ...p, web_name: p.webName }))
    );

    const results = [];

    for (const entry of leagueEntries) {
      const entryId = entry.entry_id;
      const entryName = entry.entry_name ?? "Unknown";
      const playerName = `${entry.player_first_name ?? ""} ${
        entry.player_last_name ?? ""
      }`.trim();

      if (!entryId) continue;

      try {
        const eventData = await this.client.getEntryEvent(entryId, currentGw);
        const picks = eventData.picks ?? [];

        const startingXi = [];
        const bench = [];
        let startingTotal = 0;
        let benchTotal = 0;
        const flaggedPlayers = [];

        for (const pick of picks) {
          const playerId = pick.element;
          const position = pick.position ?? 0;
          const playerInfo = draftPlayers[playerId] ?? {};
          const playerWebName = playerInfo.web_name ?? `Player ${playerId}`;
          const teamInfo = teamsMap[playerInfo.team] ?? {};

          const epData = xpOf(playerInfo) ?? {};
          const epNext = epData.epNext ?? 0;
          const chance = epData.chanceOfPlaying;
          const news = epData.news ?? "";

          const playerData = {
            id: playerId,
            name: playerWebName,
            team: teamInfo.short_name ?? "",
            position: this._getPositionName(playerInfo.element_type ?? 0),
            ep_next: epNext,
            chance_of_playing: chance,
            news,
            slot: position,
          };

          if (position <= 11) {
            startingXi.push(playerData);
            startingTotal += epNext;
          } else {
            bench.push(playerData);
            benchTotal += epNext;
            // Flag bench players with high expected points
            if (epNext >= 4) {
              flaggedPlayers.push(playerData);
            }
          }
        }

        // Sort by slot position
        startingXi.sort((a, b) => a.slot - b.slot);
        bench.sort((a, b) => a.slot - b.slot);

        results.push({
          entry_id: entryId,
          entry_name: entryName,
          player_name: playerName,
          predicted_points: Math.round(startingTotal * 10) / 10,
          bench_points: Math.round(benchTotal * 10) / 10,
          starting_xi: startingXi,
          bench,
          flagged_bench: flaggedPlayers,
        });
      } catch (e) {
        console.error(
          `Error fetching predictions for entry ${entryId}:`,
          e.message
        );
      }
    }

    // Sort by predicted points
    results.sort((a, b) => b.predicted_points - a.predicted_points);

    // Add rank
    results.forEach((entry, idx) => {
      entry.rank = idx + 1;
    });

    return {
      current_gw: currentGw,
      next_gw: nextGw,
      entries: results,
    };
  }

  async getLiveTeam(leagueId, entryId) {
    const { current_gw: currentGw, finished: gwFinalized } =
      await this.client.getGameweekState();
    const playersMap = await this.client.getPlayersMap();
    const teamsMap = await this.client.getTeamsMap();

    // Get live points for current GW
    let livePoints = {};
    let draftFixtures = [];
    try {
      const liveData = await this.client.getEventLive(currentGw);
      draftFixtures = liveData.fixtures ?? [];
      livePoints = Object.fromEntries(liveStats(liveData));
    } catch (e) {
      console.error("Error fetching live data:", e.message);
    }

    // Get fixtures for current GW to determine if games have started.
    // A team can have MULTIPLE fixtures in a double gameweek, so this is
    // an array per team.
    let gwFixtures = [];
    try {
      const fixtures = await this.client.getFixtures();
      gwFixtures = fixtures.filter((f) => f.event === currentGw);
    } catch (e) {
      console.error("Error fetching fixtures:", e.message);
    }
    // Main API fixtures failing on a fresh serverless instance (no stale
    // copy yet) used to blank every opponent and stop client polling. The
    // draft live feed carries the same GW fixtures with the same team ids.
    if (gwFixtures.length === 0) {
      gwFixtures = draftFixtures.filter((f) => f.event === currentGw);
    }

    const fixturesByTeam = {};
    const addFixture = (teamId, info) => {
      if (!fixturesByTeam[teamId]) fixturesByTeam[teamId] = [];
      fixturesByTeam[teamId].push(info);
    };

    for (const fixture of gwFixtures) {
      const homeTeamInfo = teamsMap[fixture.team_h] ?? {};
      const awayTeamInfo = teamsMap[fixture.team_a] ?? {};
      const started = fixture.started ?? false;
      const finished =
        fixture.finished_provisional ?? fixture.finished ?? false;

      addFixture(fixture.team_h, {
        fixture_id: fixture.id,
        opponent: awayTeamInfo.short_name ?? "???",
        opponent_name: awayTeamInfo.name ?? "Unknown",
        is_home: true,
        started,
        finished,
        kickoff: fixture.kickoff_time,
      });
      addFixture(fixture.team_a, {
        fixture_id: fixture.id,
        opponent: homeTeamInfo.short_name ?? "???",
        opponent_name: homeTeamInfo.name ?? "Unknown",
        is_home: false,
        started,
        finished,
        kickoff: fixture.kickoff_time,
      });
    }

    // Stable order for opponent labels
    for (const teamFixtures of Object.values(fixturesByTeam)) {
      teamFixtures.sort((a, b) =>
        (a.kickoff ?? "").localeCompare(b.kickoff ?? "")
      );
    }

    // The draft live feed sometimes freezes mid-fixture (players stuck on
    // whatever minutes they had when it stalled) while the main FPL feed
    // keeps updating. Scoring is identical in both games, so whenever the
    // main feed has more minutes for a player, its stats are the truth.
    // With no fixtures scheduled (off-season, blank GW) there is nothing
    // to reconcile, so the extra upstream fetch is skipped.
    if (currentGw > 0 && gwFixtures.length > 0) {
      try {
        livePoints = await this._mergeFresherLiveStats(
          livePoints,
          currentGw,
          playersMap
        );
      } catch (e) {
        console.error("Error reconciling live stats:", e.message);
      }
    }

    // Calculate provisional bonus points for each fixture
    const provisionalBonusByPlayer = this._calculateProvisionalBonus(
      livePoints,
      playersMap,
      fixturesByTeam
    );

    // Get team lineup (may not exist: new GW, off-season, wiped season)
    let picks = [];
    let officialSubs = [];
    let lineupAvailable = true;
    try {
      const eventData = await this.client.getEntryEvent(entryId, currentGw);
      picks = eventData.picks ?? [];
      officialSubs = eventData.subs ?? [];
    } catch (e) {
      console.error(
        `Error fetching lineup for entry ${entryId}, GW ${currentGw}:`,
        e.message
      );
      lineupAvailable = false;
    }

    // Get league entry info
    const leagueData = await this.client.getLeagueDetails(leagueId);
    const leagueEntries = leagueData.league_entries ?? [];
    const entryInfo = leagueEntries.find((e) => e.entry_id === entryId) ?? {};

    // Fixture status for the client's polling state machine (needed before
    // the picks loop - autosub projection depends on it)
    const isFinished = (f) => f.finished_provisional ?? f.finished ?? false;
    const hasActiveGames = gwFixtures.some(
      (f) => (f.started ?? false) && !isFinished(f)
    );
    const nextKickoff =
      gwFixtures
        .filter((f) => !(f.started ?? false))
        .map((f) => f.kickoff_time)
        .filter(Boolean)
        .sort()[0] ?? null;
    const liveStatus = {
      live: hasActiveGames,
      all_finished: gwFixtures.length > 0 && gwFixtures.every(isFinished),
      next_kickoff: nextKickoff,
      has_fixtures_scheduled: gwFixtures.length > 0,
    };

    const startingXi = [];
    const bench = [];

    for (const pick of picks) {
      const playerId = pick.element;
      const position = pick.position ?? 0;
      const multiplier = pick.multiplier ?? 1;

      const playerInfo = playersMap[playerId] ?? {};
      const teamInfo = teamsMap[playerInfo.team] ?? {};
      const stats = livePoints[playerId] ?? {};

      // Fixture info for this player's team (array - DGW can have two)
      const teamFixtures = fixturesByTeam[playerInfo.team] ?? [];
      const firstFixture = teamFixtures[0] ?? {};
      const fixtureStarted = teamFixtures.some((f) => f.started);
      const fixtureFinishedAll =
        teamFixtures.length > 0 && teamFixtures.every((f) => f.finished);
      // Also true for a club without a match: he cannot get minutes any more
      const nothingLeftToPlay =
        fixtureFinishedAll ||
        (gwFixtures.length > 0 &&
          teamFixtures.length === 0 &&
          playerInfo.team !== undefined);
      const opponentLabel =
        teamFixtures
          .map((f) => `${f.opponent} (${f.is_home ? "H" : "A"})`)
          .join(", ") || null;
      const hasPlayed = (stats.minutes ?? 0) > 0;

      // Get provisional bonus for this player
      const confirmedBonus = stats.bonus ?? 0;
      const provBonus = provisionalBonusByPlayer[playerId] ?? 0;
      // Use confirmed bonus if available, otherwise use provisional
      const displayBonus = confirmedBonus > 0 ? confirmedBonus : provBonus;
      const isProvisionalBonus = confirmedBonus === 0 && provBonus > 0;

      // Calculate points
      // API's total_points includes confirmed bonus but NOT provisional bonus
      const apiPoints = (stats.total_points ?? 0) * multiplier;
      // Total points including provisional bonus (for grand total)
      const points = isProvisionalBonus
        ? apiPoints + provBonus * multiplier
        : apiPoints;
      // Display points = points WITHOUT bonus (so we can show bonus separately as superscript)
      const displayPoints = isProvisionalBonus
        ? apiPoints
        : apiPoints - confirmedBonus * multiplier;

      const playerData = {
        id: playerId,
        name: playerInfo.web_name ?? `Player ${playerId}`,
        full_name: `${playerInfo.first_name ?? ""} ${
          playerInfo.second_name ?? ""
        }`.trim(),
        team: teamInfo.short_name ?? "",
        team_name: teamInfo.name ?? "",
        team_id: playerInfo.team,
        team_color: TEAM_COLORS[teamInfo.short_name] ?? "#666666",
        code: playerInfo.code ?? null,
        position: this._getPositionName(playerInfo.element_type ?? 0),
        element_type: playerInfo.element_type ?? 0,
        slot: position,
        points,
        display_points: displayPoints,
        raw_points: stats.total_points ?? 0,
        multiplier,
        minutes: stats.minutes ?? 0,
        goals: stats.goals_scored ?? 0,
        assists: stats.assists ?? 0,
        clean_sheet: stats.clean_sheets ?? 0,
        bonus: displayBonus,
        bonus_provisional: isProvisionalBonus,
        bps: stats.bps ?? 0,
        yellow_cards: stats.yellow_cards ?? 0,
        red_cards: stats.red_cards ?? 0,
        saves: stats.saves ?? 0,
        own_goals: stats.own_goals ?? 0,
        penalties_saved: stats.penalties_saved ?? 0,
        penalties_missed: stats.penalties_missed ?? 0,
        goals_conceded: stats.goals_conceded ?? 0,
        // Advanced stats
        expected_goals: parseFloat(stats.expected_goals) || 0,
        expected_assists: parseFloat(stats.expected_assists) || 0,
        expected_goal_involvements:
          parseFloat(stats.expected_goal_involvements) || 0,
        expected_goals_conceded: parseFloat(stats.expected_goals_conceded) || 0,
        defensive_contribution: stats.defensive_contribution ?? 0,
        started: stats.starts ?? 0,
        // Fixture info
        fixture_started: fixtureStarted,
        fixture_finished: fixtureFinishedAll,
        fixture_finished_all: nothingLeftToPlay,
        opponent: firstFixture.opponent ?? null,
        opponent_name: firstFixture.opponent_name ?? null,
        opponent_label: opponentLabel,
        is_home: firstFixture.is_home ?? null,
        has_played: hasPlayed,
        // Availability info
        chance_of_playing: playerInfo.chance_of_playing_next_round,
        news: playerInfo.news ?? "",
        status: playerInfo.status ?? "a",
      };

      if (position <= 11) {
        startingXi.push(playerData);
      } else {
        bench.push(playerData);
      }
    }

    // Sort by slot for formation display
    startingXi.sort((a, b) => a.slot - b.slot);
    bench.sort((a, b) => a.slot - b.slot);

    // Live autosub projection - while the GW is in progress, plus the window
    // between the last final whistle and FPL's official processing (bonus +
    // autosubs, can take hours): all minutes are known then, so the projection
    // is exact. Once current_event_finished flips, the API picks are post-sub
    // and authoritative, so the projection turns off. The picks can be fresher
    // than that flag; the subs in them say the same.
    const gwProcessed =
      (liveStatus.all_finished && gwFinalized) || officialSubs.length > 0;

    let projectedSubs = [];
    if (
      lineupAvailable &&
      liveStatus.has_fixtures_scheduled &&
      !gwProcessed
    ) {
      projectedSubs = this._projectAutosubs(startingXi, bench);
      for (const sub of projectedSubs) {
        sub.in.projected = true;
        sub.out.projected_out = true;
        // Swap slots so the sub renders in the out-player's formation slot
        const outSlot = sub.out.slot;
        sub.out.slot = sub.in.slot;
        sub.in.slot = outSlot;
        startingXi[startingXi.indexOf(sub.out)] = sub.in;
        bench[bench.indexOf(sub.in)] = sub.out;
      }
      startingXi.sort((a, b) => a.slot - b.slot);
      bench.sort((a, b) => a.slot - b.slot);
    }

    const totalPoints = startingXi.reduce((sum, p) => sum + p.points, 0);
    const benchPoints = bench.reduce((sum, p) => sum + p.points, 0);

    // Determine formation (from the effective XI)
    const formation = this._getFormation(startingXi);

    return {
      current_gw: currentGw,
      entry_id: entryId,
      entry_name: entryInfo.entry_name ?? "Unknown",
      player_name: `${entryInfo.player_first_name ?? ""} ${
        entryInfo.player_last_name ?? ""
      }`.trim(),
      lineup_available: lineupAvailable,
      total_points: totalPoints,
      bench_points: benchPoints,
      formation,
      starting_xi: startingXi,
      bench,
      live_status: liveStatus,
      projected_subs: projectedSubs.map((s) => ({
        out_id: s.out.id,
        out_name: s.out.name,
        in_id: s.in.id,
        in_name: s.in.name,
        points: s.in.points,
      })),
      timestamp: new Date().toISOString(),
    };
  }

  /**
   * Projects FPL automatic substitutions during a live gameweek.
   * A starter is OUT with 0 minutes when all of his fixtures have finished,
   * or when his club has none this gameweek.
   * A bench player is eligible IN only if he already played (conservative -
   * no speculation about players whose match is still to come, so the
   * projection converges to the official result as fixtures complete).
   * GK can only be replaced by the bench GK; outfield subs follow bench
   * order and must keep the formation legal (1 GK, 3-5 DEF, 2-5 MID, 1-3 FWD).
   */
  _projectAutosubs(startingXi, bench) {
    const isOut = (p) => p.fixture_finished_all && p.minutes === 0;
    const didPlay = (p) => p.minutes > 0;

    const subs = [];
    const replacedIds = new Set();
    const usedBenchIds = new Set();

    // Goalkeeper swap
    const gkStart = startingXi.find((p) => p.element_type === 1);
    const gkBench = bench.find((p) => p.element_type === 1);
    if (gkStart && isOut(gkStart) && gkBench && didPlay(gkBench)) {
      subs.push({ out: gkStart, in: gkBench });
      replacedIds.add(gkStart.id);
      usedBenchIds.add(gkBench.id);
    }

    const effectiveXi = () =>
      startingXi.map((p) => {
        const sub = subs.find((s) => s.out.id === p.id);
        return sub ? sub.in : p;
      });
    const formationValid = (counts) =>
      counts[1] === 1 &&
      counts[2] >= 3 &&
      counts[2] <= 5 &&
      counts[3] >= 2 &&
      counts[3] <= 5 &&
      counts[4] >= 1 &&
      counts[4] <= 3;

    // Outfield subs in bench order, each bench player used at most once,
    // replacing the first blanked starter (pitch order) that keeps the
    // formation legal. Verified against the full 2025/26 history: the chosen
    // players and totals match the official autosubs in all 45 sub-gameweeks;
    // in rare multi-sub cases the out<->in PAIRING (i.e. which slot the sub
    // renders in) can differ from FPL's bookkeeping - cosmetic only.
    const outfieldBench = bench
      .filter((p) => p.element_type !== 1)
      .sort((a, b) => a.slot - b.slot);

    for (const benchPlayer of outfieldBench) {
      if (usedBenchIds.has(benchPlayer.id) || !didPlay(benchPlayer)) continue;

      for (const starter of startingXi) {
        if (starter.element_type === 1) continue; // GK handled above
        if (replacedIds.has(starter.id) || !isOut(starter)) continue;

        const counts = { 1: 0, 2: 0, 3: 0, 4: 0 };
        for (const p of effectiveXi()) {
          counts[p.element_type] = (counts[p.element_type] ?? 0) + 1;
        }
        counts[starter.element_type] -= 1;
        counts[benchPlayer.element_type] += 1;

        if (formationValid(counts)) {
          subs.push({ out: starter, in: benchPlayer });
          replacedIds.add(starter.id);
          usedBenchIds.add(benchPlayer.id);
          break;
        }
      }
    }

    return subs;
  }

  _getFormation(startingXi) {
    const counts = { DEF: 0, MID: 0, FWD: 0 };
    for (const player of startingXi) {
      if (counts[player.position] !== undefined) {
        counts[player.position]++;
      }
    }
    return `${counts.DEF}-${counts.MID}-${counts.FWD}`;
  }

  // Bridged by web_name|team, since draft and main FPL element ids are
  // different id spaces (team ids are shared). The draft feed stays
  // authoritative as soon as its minutes catch up.
  async _mergeFresherLiveStats(livePoints, currentGw, playersMap) {
    const fplLive = await this.client.getFplEventLive(currentGw);
    const elements = fplLive.elements ?? [];
    const fplPlayers = await this.client.getFplPlayersMap();

    // A key shared by two players in either bootstrap is ambiguous - a
    // patched player could inherit a same-named teammate's stats - so
    // those players stay on draft data.
    const keyOf = (p) => `${p.web_name}|${p.team}`;
    const countKeys = (players) => {
      const counts = {};
      for (const p of players) counts[keyOf(p)] = (counts[keyOf(p)] ?? 0) + 1;
      return counts;
    };
    const mainCounts = countKeys(Object.values(fplPlayers));
    const draftCounts = countKeys(Object.values(playersMap));

    const mainStatsByKey = {};
    const list = Array.isArray(elements)
      ? elements
      : Object.entries(elements).map(([id, v]) => ({ id: parseInt(id), ...v }));
    for (const el of list) {
      const info = fplPlayers[el.id];
      if (!info) continue;
      const key = keyOf(info);
      if (mainCounts[key] !== 1 || draftCounts[key] !== 1) continue;
      mainStatsByKey[key] = el.stats ?? {};
    }

    const merged = { ...livePoints };
    for (const info of Object.values(playersMap)) {
      const main = mainStatsByKey[keyOf(info)];
      if (!main) continue;
      const draftMinutes = merged[info.id]?.minutes ?? 0;
      if ((main.minutes ?? 0) > draftMinutes) {
        merged[info.id] = main;
      }
    }
    return merged;
  }

  _calculateProvisionalBonus(livePoints, playersMap, fixturesByTeam) {
    const provisionalBonus = {};

    // Live BPS is aggregated across the whole gameweek, so once a club's
    // second match has started nobody can tell which match its BPS came from.
    // Provisional bonus is then off for both clubs of its matches: ranking
    // only the opponents would hand them points that are not theirs
    // (confirmed bonus still shows once each fixture finalizes).
    const mixedFixtures = new Set();
    for (const teamFixtures of Object.values(fixturesByTeam)) {
      const started = teamFixtures.filter((f) => f.started);
      if (started.length > 1) {
        started.forEach((f) => mixedFixtures.add(f.fixture_id));
      }
    }

    // Group all players by their fixture
    const playersByFixture = {};

    for (const [playerIdStr, stats] of Object.entries(livePoints)) {
      const playerId = parseInt(playerIdStr);
      const playerInfo = playersMap[playerId];
      if (!playerInfo) continue;

      const startedFixtures = (fixturesByTeam[playerInfo.team] ?? []).filter(
        (f) => f.started
      );
      if (startedFixtures.length !== 1) continue;
      const fixtureId = startedFixtures[0].fixture_id;
      if (mixedFixtures.has(fixtureId)) continue;

      // Only include players who have played (minutes > 0)
      const minutes = stats.minutes ?? 0;
      if (minutes === 0) continue;

      const bps = stats.bps ?? 0;

      if (!playersByFixture[fixtureId]) {
        playersByFixture[fixtureId] = [];
      }

      playersByFixture[fixtureId].push({
        playerId,
        bps,
        confirmedBonus: stats.bonus ?? 0,
      });
    }

    // Calculate provisional bonus for each fixture
    for (const [fixtureId, players] of Object.entries(playersByFixture)) {
      // Check if bonus is already confirmed for this fixture
      const hasConfirmedBonus = players.some((p) => p.confirmedBonus > 0);
      if (hasConfirmedBonus) continue;

      // Sort by BPS descending
      players.sort((a, b) => b.bps - a.bps);

      // Award bonus points with tie handling
      let bonusRemaining = 3;
      let i = 0;

      while (i < players.length && bonusRemaining > 0) {
        const currentBps = players[i].bps;

        // Find all players with the same BPS (ties)
        const tiedPlayers = [];
        while (i < players.length && players[i].bps === currentBps) {
          tiedPlayers.push(players[i]);
          i++;
        }

        // All tied players get the same bonus
        for (const player of tiedPlayers) {
          provisionalBonus[player.playerId] = bonusRemaining;
        }

        // Reduce bonus by number of tied players
        bonusRemaining -= tiedPlayers.length;
      }
    }

    return provisionalBonus;
  }

  async getGamesSchedule(gameweek = null) {
    // Built entirely from the main FPL API (fixtures, teams, events) so the
    // games tab keeps working while the draft API is down (yearly reset,
    // maintenance). Only the waivers deadline needs the draft API - optional.
    const fplData = await this.client.getFplBootstrap();
    const events = Array.isArray(fplData.events)
      ? fplData.events
      : fplData.events?.data ?? [];
    const teamsMap = Object.fromEntries(
      (fplData.teams ?? []).map((t) => [t.id, t])
    );

    const currentGw = events.find((e) => e.is_current)?.id ?? 0;
    const nextGw = events.find((e) => e.is_next)?.id ?? null;
    const targetGw = gameweek || currentGw || nextGw || 1;

    const fixtures = await this.client.getFixtures();

    let waiversDeadline = null;
    try {
      const draft = await this.client.getBootstrapStatic();
      const draftEvents = Array.isArray(draft.events)
        ? draft.events
        : draft.events?.data ?? [];
      waiversDeadline =
        draftEvents.find((e) => e.id === targetGw)?.waivers_time ?? null;
    } catch (e) {
      // draft API unavailable - no waivers info
    }

    // Filter fixtures for the target gameweek
    const gwFixtures = fixtures.filter((f) => f.event === targetGw);

    // Group fixtures by date
    const fixturesByDate = {};

    for (const fixture of gwFixtures) {
      const kickoff = fixture.kickoff_time
        ? new Date(fixture.kickoff_time)
        : null;
      const dateKey = kickoff ? kickoff.toISOString().split("T")[0] : "TBD";

      if (!fixturesByDate[dateKey]) {
        fixturesByDate[dateKey] = [];
      }

      const homeTeam = teamsMap[fixture.team_h] || {};
      const awayTeam = teamsMap[fixture.team_a] || {};

      fixturesByDate[dateKey].push({
        id: fixture.id,
        kickoff_time: fixture.kickoff_time,
        home_team_id: fixture.team_h,
        home_team: homeTeam.name || `Team ${fixture.team_h}`,
        home_team_short: homeTeam.short_name || "UNK",
        away_team_id: fixture.team_a,
        away_team: awayTeam.name || `Team ${fixture.team_a}`,
        away_team_short: awayTeam.short_name || "UNK",
        home_score: fixture.team_h_score,
        away_score: fixture.team_a_score,
        started: fixture.started || false,
        finished: fixture.finished || false,
        finished_provisional: fixture.finished_provisional || false,
      });
    }

    // Sort fixtures within each date by kickoff time
    for (const date in fixturesByDate) {
      fixturesByDate[date].sort((a, b) => {
        if (!a.kickoff_time) return 1;
        if (!b.kickoff_time) return -1;
        return new Date(a.kickoff_time) - new Date(b.kickoff_time);
      });
    }

    // Convert to array sorted by date
    const sortedDates = Object.keys(fixturesByDate).sort();
    const schedule = sortedDates.map((date) => ({
      date,
      fixtures: fixturesByDate[date],
    }));

    // The deadlines shown belong to the gameweek being looked at
    const deadlineEvent = events.find((e) => e.id === targetGw);

    return {
      current_gw: currentGw,
      selected_gw: targetGw,
      total_gws: LAST_GAMEWEEK,
      schedule,
      deadlines: {
        gw_deadline: deadlineEvent?.deadline_time ?? null,
        waivers_deadline: waiversDeadline,
        gw: targetGw,
      },
    };
  }

  async getFixtureStats(fixtureId) {
    const fixture = await this.client.getFixtureStats(fixtureId);
    if (!fixture) return null;

    // Use FPL players map (not Draft API) since fixture stats use FPL element IDs
    const playersMap = await this.client.getFplPlayersMap();
    const teamsMap = await this.client.getTeamsMap();

    const homeTeam = teamsMap[fixture.team_h] || {};
    const awayTeam = teamsMap[fixture.team_a] || {};

    // Process stats - the API returns stats as an array with identifier and values
    const processStats = (statsArray) => {
      const result = {};
      if (!statsArray) return result;

      for (const stat of statsArray) {
        const identifier = stat.identifier;
        result[identifier] = {
          home: (stat.h || []).map((s) => ({
            player_id: s.element,
            player_name:
              playersMap[s.element]?.web_name || `Player ${s.element}`,
            value: s.value,
          })),
          away: (stat.a || []).map((s) => ({
            player_id: s.element,
            player_name:
              playersMap[s.element]?.web_name || `Player ${s.element}`,
            value: s.value,
          })),
        };
      }
      return result;
    };

    const stats = processStats(fixture.stats);

    return {
      id: fixture.id,
      home_team: homeTeam.name || "Unknown",
      home_team_short: homeTeam.short_name || "UNK",
      home_team_id: fixture.team_h,
      away_team: awayTeam.name || "Unknown",
      away_team_short: awayTeam.short_name || "UNK",
      away_team_id: fixture.team_a,
      home_score: fixture.team_h_score,
      away_score: fixture.team_a_score,
      started: fixture.started || false,
      finished: fixture.finished || false,
      finished_provisional: fixture.finished_provisional || false,
      minutes: fixture.minutes || 0,
      stats: {
        goals_scored: stats.goals_scored || { home: [], away: [] },
        assists: stats.assists || { home: [], away: [] },
        own_goals: stats.own_goals || { home: [], away: [] },
        penalties_saved: stats.penalties_saved || { home: [], away: [] },
        penalties_missed: stats.penalties_missed || { home: [], away: [] },
        yellow_cards: stats.yellow_cards || { home: [], away: [] },
        red_cards: stats.red_cards || { home: [], away: [] },
        saves: stats.saves || { home: [], away: [] },
        bonus: stats.bonus || { home: [], away: [] },
        bps: stats.bps || { home: [], away: [] },
        defensive_contribution: stats.defensive_contribution || {
          home: [],
          away: [],
        },
      },
    };
  }
}
