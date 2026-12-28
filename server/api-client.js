/**
 * FPL Draft API Client
 * Handles all communication with the draft.premierleague.com API
 */
import axios from "axios";
import { config } from "./config.js";
import { cache, CACHE_TTL } from "./cache.js";

export class FPLDraftClient {
  constructor() {
    this.baseUrl = config.API_BASE_URL;
    this.fplUrl = config.FPL_API_URL;

    // Create axios instance with default config
    this.client = axios.create({
      headers: {
        "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)",
        Accept: "application/json",
      },
    });
  }

  // One retry on failure: the FPL APIs throw occasional transient errors
  // (429 bursts, network blips), and during a live match a single failed
  // fetch would blank fixture/points data for a whole 30s cache cycle.
  async _get(url) {
    try {
      return await this._fetchJson(url);
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 300));
      return this._fetchJson(url);
    }
  }

  // GET that refuses non-JSON payloads: during the yearly reset (and
  // maintenance windows) the FPL APIs return an HTML "Game Updating" page
  // with HTTP 200 - that must never be cached or treated as data.
  async _fetchJson(url) {
    const response = await this.client.get(url);
    if (typeof response.data !== "object" || response.data === null) {
      throw new Error("FPL is updating - live data is unavailable right now");
    }
    return response.data;
  }

  async getBootstrapStatic() {
    return cache.wrap(
      "bootstrap:static",
      async () => {
        return this._get(`${this.baseUrl}/bootstrap-static`);
      },
      CACHE_TTL.BOOTSTRAP
    );
  }

  async getLeagueDetails(leagueId) {
    return cache.wrap(
      `league:${leagueId}:details`,
      async () => {
        return this._get(`${this.baseUrl}/league/${leagueId}/details`);
      },
      CACHE_TTL.LEAGUE_DETAILS
    );
  }

  async getTransactions(leagueId) {
    return cache.wrap(
      `league:${leagueId}:transactions:raw`,
      async () => {
        return this._get(`${this.baseUrl}/draft/league/${leagueId}/transactions`);
      },
      CACHE_TTL.TRANSACTIONS_RAW
    );
  }

  async getDraftChoices(leagueId) {
    return cache.wrap(
      `league:${leagueId}:draft-choices`,
      async () => {
        return this._get(`${this.baseUrl}/draft/${leagueId}/choices`);
      },
      CACHE_TTL.DRAFT_CHOICES
    );
  }

  async getElementStatus(leagueId) {
    return cache.wrap(
      `league:${leagueId}:element-status`,
      async () => {
        return this._get(`${this.baseUrl}/league/${leagueId}/element-status`);
      },
      CACHE_TTL.ELEMENT_STATUS
    );
  }

  // Past gameweeks are finalized and never change, so their live/lineup
  // payloads get a long TTL - the season-wide sweeps (bench, transactions)
  // would otherwise refetch ~38 gameweeks on every 6h recompute.
  async _pastGwTtl(eventId, liveTtl) {
    const currentGw = await this.getCurrentGameweek();
    return currentGw > 0 && eventId < currentGw
      ? CACHE_TTL.FINISHED_GW
      : liveTtl;
  }

  async getEntryEvent(entryId, eventId) {
    return cache.wrap(
      `entry:${entryId}:event:${eventId}`,
      async () => {
        return this._get(`${this.baseUrl}/entry/${entryId}/event/${eventId}`);
      },
      await this._pastGwTtl(eventId, CACHE_TTL.ENTRY_EVENT),
      { staleTtl: CACHE_TTL.STALE_FALLBACK }
    );
  }

  async getEntryHistory(entryId) {
    return cache.wrap(
      `entry:${entryId}:history`,
      async () => {
        return this._get(`${this.baseUrl}/entry/${entryId}/history`);
      },
      CACHE_TTL.ENTRY_HISTORY
    );
  }

  async getGame() {
    return cache.wrap(
      "game:current",
      async () => {
        return this._get(`${this.baseUrl}/game`);
      },
      CACHE_TTL.GAMEWEEK_DATES
    );
  }

  async getCurrentGameweek() {
    const gameData = await this.getGame();
    // null before the season's first deadline - nothing played yet
    return gameData.current_event ?? 0;
  }

  // Same /game payload as getGame(), but under a 30s key: current_event_finished
  // flips when FPL finalizes the GW (bonus + autosubs), and the 24h schedule
  // cache would hold the stale value for a day.
  async getGameStatus() {
    return cache.wrap(
      "game:status",
      async () => {
        return this._get(`${this.baseUrl}/game`);
      },
      CACHE_TTL.LIVE_DATA
    );
  }

  async getDeadlines() {
    const bootstrap = await this.getBootstrapStatic();
    const currentGw = await this.getCurrentGameweek();
    const eventsContainer = bootstrap.events ?? {};

    const events = Array.isArray(eventsContainer)
      ? eventsContainer
      : eventsContainer.data ?? [];

    // Find current and next GW events
    const currentEvent = events.find((e) => e.id === currentGw);
    const nextEvent = events.find((e) => e.id === currentGw + 1);

    return {
      current_gw: currentGw,
      current_deadline: currentEvent?.deadline_time ?? null,
      current_waivers: currentEvent?.waivers_time ?? null,
      next_gw: currentGw + 1,
      next_deadline: nextEvent?.deadline_time ?? null,
      next_waivers: nextEvent?.waivers_time ?? null,
    };
  }

  async getGameweekDates() {
    return cache.wrap(
      "gameweek:dates",
      async () => {
        const bootstrap = await this.getBootstrapStatic();
        const eventsContainer = bootstrap.events ?? {};

        // Events can be a dict with 'data' or a list
        const events = Array.isArray(eventsContainer)
          ? eventsContainer
          : eventsContainer.data ?? [];

        const gameweekDates = {};

        for (const event of events) {
          const gwId = event.id;
          const deadline = event.deadline_time;

          if (gwId && deadline) {
            try {
              const dt = new Date(deadline);
              gameweekDates[gwId] = {
                month: dt.toLocaleString("en-US", { month: "long" }),
                monthNum: dt.getMonth() + 1,
                year: dt.getFullYear(),
                date: dt,
              };
            } catch (e) {
              // Skip invalid dates
            }
          }
        }

        return gameweekDates;
      },
      CACHE_TTL.GAMEWEEK_DATES
    );
  }

  async getPlayersMap() {
    const bootstrap = await this.getBootstrapStatic();
    const elements = bootstrap.elements ?? [];
    return Object.fromEntries(elements.map((p) => [p.id, p]));
  }

  async getTeamsMap() {
    const bootstrap = await this.getBootstrapStatic();
    const teams = bootstrap.teams ?? [];
    return Object.fromEntries(teams.map((t) => [t.id, t]));
  }

  async getEventLive(eventId) {
    return cache.wrap(
      `event:${eventId}:live`,
      async () => {
        return this._get(`${this.baseUrl}/event/${eventId}/live`);
      },
      await this._pastGwTtl(eventId, CACHE_TTL.LIVE_DATA),
      { staleTtl: CACHE_TTL.STALE_FALLBACK }
    );
  }

  async getFplEventLive(eventId) {
    // Main FPL API's live feed. The draft one sometimes freezes mid-fixture,
    // this one is used to patch over it (see _mergeFresherLiveStats).
    return cache.wrap(
      `fpl:event:${eventId}:live`,
      async () => {
        return this._get(`${this.fplUrl}/event/${eventId}/live/`);
      },
      CACHE_TTL.LIVE_DATA,
      { staleTtl: CACHE_TTL.STALE_FALLBACK }
    );
  }

  async getFixtures() {
    // Fixtures endpoint is only on the main FPL API
    return cache.wrap(
      "fixtures:all",
      async () => {
        return this._get(`${this.fplUrl}/fixtures/`);
      },
      CACHE_TTL.LIVE_DATA,
      { staleTtl: CACHE_TTL.STALE_FALLBACK }
    );
  }

  async getFixtureStats(fixtureId) {
    // Find the fixture in the shared fixtures cache (the API has no
    // single-fixture endpoint)
    return cache.wrap(
      `fixture:${fixtureId}:stats`,
      async () => {
        const fixtures = await this.getFixtures();
        const fixture = fixtures.find((f) => f.id === fixtureId);
        return fixture || null;
      },
      CACHE_TTL.FIXTURE_STATS
    );
  }

  async getFplBootstrap() {
    return cache.wrap(
      "fpl:bootstrap",
      async () => {
        return this._get(`${this.fplUrl}/bootstrap-static/`);
      },
      CACHE_TTL.BOOTSTRAP
    );
  }

  async getFplPlayersMap() {
    const fplData = await this.getFplBootstrap();
    const elements = fplData.elements ?? [];
    return Object.fromEntries(
      elements.map((p) => [p.id, { web_name: p.web_name, team: p.team }])
    );
  }

  async getElementSummary(elementId) {
    return cache.wrap(
      `element-summary:${elementId}`,
      async () => {
        return this._get(`${this.baseUrl}/element-summary/${elementId}`);
      },
      CACHE_TTL.ELEMENT_SUMMARY,
      { staleTtl: CACHE_TTL.STALE_FALLBACK }
    );
  }

  // The Draft API leaves ep_next empty, so it comes from the main game. The
  // permanent player `code` is the one id both APIs share.
  async getEpNextByCode() {
    const fplData = await this.getFplBootstrap();
    const byCode = {};
    for (const p of fplData.elements ?? []) {
      const ep = parseFloat(p.ep_next);
      if (Number.isFinite(ep)) byCode[p.code] = ep;
    }
    return byCode;
  }

  async getExpectedPointsMap() {
    const fplData = await this.getFplBootstrap();
    const elements = fplData.elements ?? [];

    return Object.fromEntries(
      elements.map((p) => [
        p.id,
        {
          epNext: parseFloat(p.ep_next) || 0,
          epThis: parseFloat(p.ep_this) || 0,
          webName: p.web_name ?? "",
          team: p.team,
          form: parseFloat(p.form) || 0,
          news: p.news ?? "",
          chanceOfPlaying: p.chance_of_playing_next_round,
        },
      ])
    );
  }

  async getAllPlayersData() {
    const fplData = await this.getFplBootstrap();
    const elements = fplData.elements ?? [];
    const teams = Object.fromEntries(
      (fplData.teams ?? []).map((t) => [t.id, t])
    );
    const positions = { 1: "GK", 2: "DEF", 3: "MID", 4: "FWD" };

    const players = elements.map((p) => {
      const epNext = parseFloat(p.ep_next) || 0;
      const teamInfo = teams[p.team] ?? {};
      const minutes = parseInt(p.minutes) || 0;
      const minutes90 = minutes / 90 || 1; // Avoid division by zero

      return {
        id: p.id,
        code: p.code ?? null,
        name: p.web_name ?? "",
        full_name: `${p.first_name ?? ""} ${p.second_name ?? ""}`.trim(),
        team: teamInfo.short_name ?? "",
        team_name: teamInfo.name ?? "",
        position: positions[p.element_type] ?? "",
        position_id: p.element_type,
        ep_next: epNext,
        form: parseFloat(p.form) || 0,
        news: p.news ?? "",
        chance_of_playing: p.chance_of_playing_next_round,
        total_points: p.total_points ?? 0,
        minutes: minutes,
        // Per 90 stats
        expected_goals_per_90: (parseFloat(p.expected_goals) || 0) / minutes90,
        expected_assists_per_90: (parseFloat(p.expected_assists) || 0) / minutes90,
        expected_goal_involvements_per_90: (parseFloat(p.expected_goal_involvements) || 0) / minutes90,
        expected_goals_conceded_per_90: (parseFloat(p.expected_goals_conceded) || 0) / minutes90,
        defensive_contributions_per_90: parseFloat(p.defensive_contribution_per_90) || 0,
        // Raw stats
        expected_goals: parseFloat(p.expected_goals) || 0,
        expected_assists: parseFloat(p.expected_assists) || 0,
        expected_goal_involvements: parseFloat(p.expected_goal_involvements) || 0,
        expected_goals_conceded: parseFloat(p.expected_goals_conceded) || 0,
      };
    });

    return players.sort((a, b) => b.ep_next - a.ep_next);
  }

  async getOwnedPlayersInLeague(leagueId) {
    // element-status is the authoritative ownership source: one request,
    // covers every owned player regardless of lineup
    const [statusData, leagueData, draftPlayersMap, fplData] =
      await Promise.all([
        this.getElementStatus(leagueId),
        this.getLeagueDetails(leagueId),
        this.getPlayersMap(),
        this.getFplBootstrap(),
      ]);

    const fplPlayers = fplData.elements ?? [];

    // Create a map: "web_name|team_id" -> FPL ID
    // Using name + team makes it more unique (handles players with same name on different teams)
    const keyToFplId = {};
    for (const player of fplPlayers) {
      const name = (player.web_name || "").toLowerCase().trim();
      const team = player.team;
      if (name && team) {
        const key = `${name}|${team}`;
        keyToFplId[key] = player.id;
      }
    }

    // element_status.owner is the FPL entry_id (matches league_entries[].entry_id)
    const entryById = {};
    for (const entry of leagueData.league_entries ?? []) {
      if (entry.entry_id) {
        entryById[entry.entry_id] = {
          entry_id: entry.entry_id,
          entry_name: entry.entry_name ?? "",
          manager: `${entry.player_first_name ?? ""} ${
            entry.player_last_name ?? ""
          }`.trim(),
        };
      }
    }

    const ownedFplIds = new Set();
    const ownedBy = {};

    for (const row of statusData.element_status ?? []) {
      if (row.owner === null || row.owner === undefined) continue;

      const draftPlayerInfo = draftPlayersMap[row.element];
      if (!draftPlayerInfo) continue;

      const playerName = (draftPlayerInfo.web_name || "").toLowerCase().trim();
      const key = `${playerName}|${draftPlayerInfo.team}`;
      const fplId = keyToFplId[key];

      if (fplId) {
        ownedFplIds.add(fplId);
        const owner = entryById[row.owner];
        if (owner) {
          ownedBy[fplId] = owner;
        }
      } else {
        console.log(
          `[DEBUG] Could not map: ${draftPlayerInfo.web_name} (${draftPlayerInfo.team}) - Draft ID: ${row.element}`
        );
      }
    }

    return { ownedFplIds, ownedBy };
  }
}
