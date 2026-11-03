// FPL Draft Tracker - Frontend JavaScript

// Hall of fame for finished seasons. The Draft API only serves the current
// season (league IDs reset every year), so this history is maintained by hand.
// Add a new entry at the top of the array after each season ends, and run
// `node scripts/snapshot-season.mjs <leagueId> <slug>` (while the season is
// still on the API) to capture the full recap into static/legacy/<slug>.json.
const LEGACY_SEASONS = [
  {
    season: "2025/26",
    data: "/static/legacy/2025-26.json",
    podium: [
      { rank: 1, manager: "Aleksandar Mikic" },
      { rank: 2, manager: "Mladen Savic" },
      { rank: 3, manager: "Uros Krasnic" },
    ],
  },
  {
    season: "2024/25",
    podium: [
      { rank: 1, manager: "Mladen Savic" },
      { rank: 2, manager: "Aleksandar Mikic" },
      { rank: 3, manager: "Uros Krasnic" },
    ],
  },
];

// Cash won/lost by rank, in RSD. Season cash sums every completed month plus
// two bigger payouts: the standings after GW19, and the final season standings.
const CASH_BY_RANK = { 1: 3500, 2: -1500, 3: -2000 };
const BIG_CASH_BY_RANK = { 1: 20000, 2: -8000, 3: -12000 };
const MID_SEASON_GW = 19;
const LAST_GW = 38;

// Hand-settled months (home league only), keyed by month_key then entry id.
// October 2026 ended in a points tie before a tie-breaker existed, so the
// league agreed to split it.
const MONTH_CASH_OVERRIDES = {
  "2026-10": { 781: 1000, 196788: 1000, 195976: -2000 },
};

// Race chart geometry in viewBox coordinates. Shared by the chart itself and
// the hover crosshair so the two can never drift apart.
const RACE_GEOM = {
  W: 800,
  H: 400,
  M: { top: 16, right: 118, bottom: 34, left: 52 },
};

class FPLDraftApp {
  constructor() {
    this.leagueId = null;
    // The server-configured league is the "home" league: cash + legacy are
    // agreements specific to it and hide for any other (guest) league
    this.homeLeagueId = "";
    this.isHomeLeague = true;
    this.currentTab = "standings";
    this.currentStandingsSubTab = "season";
    this.currentStatsSubTab = "playerdata";
    this.standingsData = null;
    this.monthlyData = null;
    this.benchData = null;
    this.benchDataLoaded = false;
    this.inFormData = null;
    this.inFormDataLoaded = false;
    this.fixturesData = null;
    this.fixturesDataLoaded = false;
    this.predictionsData = null;
    this.predictionsDataLoaded = false;
    this.draftData = null;
    this.draftDataLoaded = false;
    this.raceData = null;
    this.raceDataLoaded = false;
    this.transfersData = null;
    this.transfersDataLoaded = false;
    this.transfersManagerFilter = null;
    this.playerDataCache = {};
    this.playerData = null;
    this.playerDataFilter = "available";
    this.playerSortBy = "ep_next";
    this.playerPositionFilters = [];
    // Temporary filter state (for modal)
    this.tempPlayerSortBy = "ep_next";
    this.tempPlayerPositionFilters = ["GK", "DEF", "MID", "FWD"];
    this.playerSearchTimer = null;

    // Games tab state
    this.gamesData = null;
    this.selectedGw = null;
    this.gamesCache = {};

    // Live tab state
    this.liveData = null;
    this.liveEntryId = null;
    this.livePollTimer = null;
    this.livePollIsInterval = false;
    this.lastLivePoints = {};

    this.init();
  }

  init() {
    // DOM elements
    this.leagueInput = document.getElementById("leagueId");
    this.loadBtn = document.getElementById("loadLeague");
    this.leagueChips = document.getElementById("leagueChips");
    this.leagueInfo = document.getElementById("leagueInfo");
    this.leagueName = document.getElementById("leagueName");
    this.currentGw = document.getElementById("currentGw");
    this.standingsBody = document.getElementById("standingsBody");
    this.monthlyContainer = document.getElementById("monthlyContainer");
    this.legacyContainer = document.getElementById("legacyContainer");
    this.benchStatsContainer = document.getElementById("benchStatsContainer");
    this.draftContainer = document.getElementById("draftContainer");
    this.raceContainer = document.getElementById("raceContainer");
    this.transfersContainer = document.getElementById("transfersContainer");
    this.inFormContainer = document.getElementById("inFormContainer");
    this.fixturesContainer = document.getElementById("fixturesContainer");
    this.predictionsContainer = document.getElementById("predictionsContainer");
    this.playerDataResults = document.getElementById("playerDataResults");
    this.playerSearch = document.getElementById("playerSearch");
    this.playerDataNextGw = document.getElementById("playerDataNextGw");
    this.loadingOverlay = document.getElementById("loadingOverlay");
    this.errorToast = document.getElementById("errorToast");
    this.errorMessage = document.getElementById("errorMessage");
    this.deadlinesContainer = document.getElementById("deadlinesContainer");
    this.gamesContainer = document.getElementById("gamesContainer");
    this.gamesGw = document.getElementById("gamesGw");
    this.prevGwBtn = document.getElementById("prevGw");
    this.nextGwBtn = document.getElementById("nextGw");
    this.playerModal = document.getElementById("playerModal");
    this.playerModalBody = document.getElementById("playerModalBody");

    // Event listeners
    this.loadBtn.addEventListener("click", () => this.loadLeague());
    this.leagueInput.addEventListener("keypress", (e) => {
      if (e.key === "Enter") this.loadLeague();
    });

    // Main tab switching
    document.querySelectorAll(".tab").forEach((tab) => {
      tab.addEventListener("click", () => this.switchTab(tab.dataset.tab));
    });

    // Sub-tab switching (standings and stats)
    document.querySelectorAll(".sub-tab").forEach((tab) => {
      tab.addEventListener("click", () => {
        const isStandingsSubTab = tab.closest(".standings-sub-tabs") !== null;
        if (isStandingsSubTab) {
          this.switchStandingsSubTab(tab.dataset.subtab);
        } else {
          this.switchStatsSubTab(tab.dataset.subtab);
        }
      });
    });

    // Player search - debounced, every keystroke re-filters and re-sorts
    // the whole player list
    this.playerSearch.addEventListener("input", (e) => {
      const value = e.target.value;
      clearTimeout(this.playerSearchTimer);
      this.playerSearchTimer = setTimeout(() => {
        this.handlePlayerSearch(value);
      }, 200);
    });

    // Player data filter tabs (use event delegation since tabs might not exist initially)
    document.addEventListener("click", (e) => {
      if (e.target.closest(".player-data-filter-tab")) {
        const tab = e.target.closest(".player-data-filter-tab");
        const filter = tab.dataset.filter;
        this.switchPlayerDataFilter(filter);
      }
    });

    // Filters button toggle (show modal)
    document.addEventListener("click", (e) => {
      if (e.target.closest("#filtersBtn")) {
        this.showFiltersModal();
      }
      // Close modal when clicking outside
      if (e.target.id === "filtersModal") {
        this.closeFiltersModal();
      }
    });

    // Position filter checkboxes (update temp state only)
    document.addEventListener("change", (e) => {
      if (e.target.classList.contains("position-filter-checkbox")) {
        // Update temp state, don't apply yet
        const checkedBoxes = document.querySelectorAll(
          ".position-filter-checkbox:checked"
        );
        this.tempPlayerPositionFilters = Array.from(checkedBoxes).map(
          (cb) => cb.value
        );
      }
    });

    // Sort dropdown (update temp state only)
    document.addEventListener("change", (e) => {
      if (e.target.id === "sortBySelect") {
        // Update temp state, don't apply yet
        this.tempPlayerSortBy = e.target.value;
      }
    });

    // Games GW navigation
    this.prevGwBtn.addEventListener("click", () => this.changeGw(-1));
    this.nextGwBtn.addEventListener("click", () => this.changeGw(1));

    // Live info tooltip
    this.setupLiveInfoTooltip();

    // Handle URL navigation
    this.setupUrlNavigation();

    // Setup player modal
    this.setupPlayerModal();

    // Live push notifications bell
    this.setupNotifyButton();

    // Scroll hints (fade + chevron) for horizontally scrollable sub-tabs
    this.setupSubTabScrollHints();

    // Tap na push notifikaciju dok je app vec otvoren - SW javi porukom da
    // predjemo na Live (fragment-navigacija ne okida popstate)
    if ("serviceWorker" in navigator) {
      navigator.serviceWorker.addEventListener("message", (e) => {
        if (e.data?.type === "open-live") this.switchTab("live");
      });
    }

    // Pause live polling while the app is backgrounded (PWA battery/data);
    // refresh immediately on return
    document.addEventListener("visibilitychange", () => {
      if (document.hidden) {
        this.stopLivePolling();
      } else if (this.currentTab === "live" && this.liveEntryId) {
        this.refreshLiveData();
      }
    });

    // Legacy data is static, render it once up front
    this.renderLegacy();

    // Check for saved league ID or configured one
    this.checkConfig();
  }

  setupSubTabScrollHints() {
    document.querySelectorAll(".sub-tabs-wrap").forEach((wrap) => {
      const nav = wrap.querySelector(".sub-tabs");
      if (!nav) return;

      const update = () => {
        const maxScroll = nav.scrollWidth - nav.clientWidth;
        wrap.classList.toggle(
          "scroll-right",
          maxScroll > 2 && nav.scrollLeft < maxScroll - 2
        );
        wrap.classList.toggle("scroll-left", nav.scrollLeft > 2);
      };

      nav.addEventListener("scroll", update, { passive: true });
      // Fires on window resize AND when the nav becomes visible (tab switch)
      new ResizeObserver(update).observe(nav);
      update();
    });
  }

  setupPlayerModal() {
    // Close on backdrop click
    this.playerModal
      .querySelector(".player-modal-backdrop")
      .addEventListener("click", () => {
        this.closePlayerModal();
      });

    // Close on X button click
    this.playerModal
      .querySelector(".player-modal-close")
      .addEventListener("click", () => {
        this.closePlayerModal();
      });

    // Close on Escape key
    document.addEventListener("keydown", (e) => {
      if (
        e.key === "Escape" &&
        !this.playerModal.classList.contains("hidden")
      ) {
        this.closePlayerModal();
      }
    });
  }

  openPlayerModal(playerId) {
    // Find player in live data
    if (!this.liveData) return;

    const allPlayers = [
      ...(this.liveData.starting_xi || []),
      ...(this.liveData.bench || []),
    ];
    const player = allPlayers.find((p) => p.id === playerId);
    if (!player) return;

    this.playerModalBody.innerHTML = this.renderPlayerModalContent(player);
    this.playerModal.classList.remove("hidden");
  }

  closePlayerModal() {
    this.playerModal.classList.add("hidden");
  }

  renderPlayerModalContent(player) {
    const jerseyPath = this.getJerseyPath(player.team, player.position);
    const jerseyHtml = jerseyPath
      ? `<img src="${jerseyPath}" alt="${player.team}" onerror="this.style.display='none';this.nextElementSibling.style.display='block';"><div class="jersey-fallback" style="display:none;">${this.renderFallbackJersey(
          player.team_color
        )}</div>`
      : this.renderFallbackJersey(player.team_color);

    const matchStatus = player.fixture_finished
      ? "FT"
      : player.fixture_started
      ? `${player.minutes}'`
      : "Not started";

    const opponent = player.opponent_label ?? "-";

    // Build stats array - only show relevant ones
    const stats = [];
    const isDefender = ["GK", "DEF"].includes(player.position);
    const isAttacker = ["MID", "FWD"].includes(player.position);

    // Minutes with started indicator - only show "Sub" if they actually played as sub
    let minutesDisplay = player.minutes;
    if (player.fixture_started) {
      if (player.started) {
        minutesDisplay = `${player.minutes} (Started)`;
      } else if (player.minutes > 0) {
        minutesDisplay = `${player.minutes} (Sub)`;
      }
      // If not started and 0 minutes, just show "0" (didn't play)
    }
    stats.push({
      label: "Minutes",
      value: minutesDisplay,
      show: true,
    });

    // Goals & Assists
    if (player.goals > 0) {
      stats.push({ label: "Goals", value: player.goals, class: "highlight" });
    }
    if (player.assists > 0) {
      stats.push({
        label: "Assists",
        value: player.assists,
        class: "highlight",
      });
    }

    // xG & xA for attackers/midfielders (show if game started)
    if (isAttacker && player.fixture_started) {
      if (player.expected_goals > 0) {
        stats.push({ label: "xG", value: player.expected_goals.toFixed(2) });
      }
      if (player.expected_assists > 0) {
        stats.push({ label: "xA", value: player.expected_assists.toFixed(2) });
      }
    }

    // Clean sheet & defensive stats for GK/DEF
    if (isDefender) {
      if (player.clean_sheet > 0) {
        stats.push({ label: "Clean Sheet", value: "✓", class: "highlight" });
      }
      if (player.goals_conceded > 0) {
        stats.push({ label: "Goals Conceded", value: player.goals_conceded });
      }
      // xGC for defenders
      if (player.fixture_started && player.expected_goals_conceded > 0) {
        stats.push({
          label: "xGC",
          value: player.expected_goals_conceded.toFixed(2),
        });
      }
    }

    // Saves for GK
    if (player.saves > 0) {
      stats.push({ label: "Saves", value: player.saves });
    }

    // Defensive contribution (for all positions that have it)
    if (player.defensive_contribution > 0) {
      stats.push({
        label: "Def. Contrib.",
        value: player.defensive_contribution,
      });
    }

    // Cards and negatives
    if (player.yellow_cards > 0) {
      stats.push({
        label: "Yellow Card",
        value: player.yellow_cards,
        class: "warning",
      });
    }
    if (player.red_cards > 0) {
      stats.push({
        label: "Red Card",
        value: player.red_cards,
        class: "danger",
      });
    }
    if (player.own_goals > 0) {
      stats.push({
        label: "Own Goals",
        value: player.own_goals,
        class: "danger",
      });
    }
    if (player.penalties_saved > 0) {
      stats.push({
        label: "Pen Saved",
        value: player.penalties_saved,
        class: "highlight",
      });
    }
    if (player.penalties_missed > 0) {
      stats.push({
        label: "Pen Missed",
        value: player.penalties_missed,
        class: "danger",
      });
    }

    // BPS & Bonus
    stats.push({
      label: "BPS",
      value: player.bps,
      show: player.fixture_started,
    });

    if (player.bonus > 0) {
      const bonusLabel = player.bonus_provisional ? "Bonus (prov.)" : "Bonus";
      stats.push({
        label: bonusLabel,
        value: player.bonus,
        class: "highlight",
      });
    }

    const statsHtml = stats
      .filter((s) => s.show !== false)
      .map(
        (s) => `
        <div class="modal-stat-item">
          <span class="modal-stat-label">${s.label}</span>
          <span class="modal-stat-value ${s.class || ""}">${s.value}</span>
        </div>
      `
      )
      .join("");

    return `
      <div class="modal-player-header">
        <div class="modal-player-jersey">${jerseyHtml}</div>
        <div class="modal-player-info">
          <h3>${this.escapeHtml(player.full_name || player.name)}</h3>
          <div class="modal-player-meta">${player.position} · ${
      player.team_name || player.team
    }</div>
        </div>
      </div>
      ${
        player.news
          ? `<div class="modal-player-news">${this.escapeHtml(
              player.news
            )}</div>`
          : ""
      }
      <div class="modal-player-points">
        <div class="points-value">${player.points}</div>
        <div class="points-label">Points${
          player.multiplier > 1 ? ` (×${player.multiplier})` : ""
        }</div>
      </div>
      <div class="modal-stat-item full-width" style="margin-bottom: 12px;">
        <span class="modal-stat-label">vs ${opponent}</span>
        <span class="modal-stat-value">${matchStatus}</span>
      </div>
      <div class="modal-stats-grid">
        ${statsHtml}
      </div>
    `;
  }

  setupUrlNavigation() {
    // Restore tab from URL on load (visual only, data loaded after league loads)
    this.restoreTabFromUrl(true);

    // Listen for back/forward browser navigation
    window.addEventListener("popstate", () => {
      this.restoreTabFromUrl();
    });
  }

  restoreTabFromUrl(visualOnly = false) {
    const hash = window.location.hash.slice(1); // Remove #
    if (!hash) return;

    const parts = hash.split("/");
    const mainTab = parts[0];
    const subTab = parts[1];

    // Valid main tabs
    const validTabs = ["standings", "games", "stats", "live"];
    if (validTabs.includes(mainTab)) {
      // Just update visual state, don't trigger data loading
      if (visualOnly) {
        this.currentTab = mainTab;
        document.querySelectorAll(".tab").forEach((tab) => {
          tab.classList.toggle("active", tab.dataset.tab === mainTab);
        });
        document.querySelectorAll(".tab-content").forEach((content) => {
          content.classList.toggle("active", content.id === `${mainTab}-tab`);
        });

        // Handle standings sub-tabs
        if (mainTab === "standings" && subTab) {
          const validStandingsSubTabs = [
        "season",
        "monthly",
        "race",
        ...(this.isHomeLeague ? ["legacy"] : []),
      ];
          if (validStandingsSubTabs.includes(subTab)) {
            this.currentStandingsSubTab = subTab;
            document
              .querySelectorAll(".standings-sub-tabs .sub-tab")
              .forEach((tab) => {
                tab.classList.toggle("active", tab.dataset.subtab === subTab);
              });
            document
              .querySelectorAll("#standings-tab .subtab-content")
              .forEach((content) => {
                content.classList.toggle(
                  "active",
                  content.id === `${subTab}-subtab`
                );
              });
          }
        }

        // Handle stats sub-tabs
        if (mainTab === "stats" && subTab) {
          const validStatsSubTabs = [
            "playerdata",
            "teamep",
            "inform",
            "fixtures",
            "bench",
            "draft",
            "transfers",
          ];
          if (validStatsSubTabs.includes(subTab)) {
            this.currentStatsSubTab = subTab;
            document.querySelectorAll("#stats-tab .sub-tab").forEach((tab) => {
              tab.classList.toggle("active", tab.dataset.subtab === subTab);
            });
            document
              .querySelectorAll("#stats-tab .subtab-content")
              .forEach((content) => {
                content.classList.toggle(
                  "active",
                  content.id === `${subTab}-subtab`
                );
              });
          }
        }
      } else {
        this.switchTab(mainTab, false);
        if (mainTab === "standings" && subTab) {
          const validStandingsSubTabs = [
        "season",
        "monthly",
        "race",
        ...(this.isHomeLeague ? ["legacy"] : []),
      ];
          if (validStandingsSubTabs.includes(subTab)) {
            this.switchStandingsSubTab(subTab, false);
          }
        }
        if (mainTab === "stats" && subTab) {
          const validStatsSubTabs = [
            "playerdata",
            "teamep",
            "inform",
            "fixtures",
            "bench",
            "draft",
            "transfers",
          ];
          if (validStatsSubTabs.includes(subTab)) {
            this.switchStatsSubTab(subTab, false);
          }
        }
      }
    }
  }

  updateUrl() {
    let hash = this.currentTab;
    if (this.currentTab === "standings") {
      hash += "/" + this.currentStandingsSubTab;
    } else if (this.currentTab === "stats") {
      hash += "/" + this.currentStatsSubTab;
    }
    history.pushState(null, "", "#" + hash);
  }

  async checkConfig() {
    try {
      const response = await fetch("/api/config");
      const config = await response.json();
      this.homeLeagueId = String(config.home_league_id ?? config.league_id ?? "");
      this.vapidPublicKey = config.vapid_public_key || "";
      this.pushBackendEnabled = !!config.push_enabled;
      this.updateNotifyButton();
      this.ensurePushSubscription();

      // Whatever league was used last on this device loads again; first-time
      // visitors just get asked for a league id. The home league is never
      // advertised - regulars carry it in localStorage already.
      const savedLeague = localStorage.getItem("fpl_league_id");
      if (savedLeague) {
        this.leagueInput.value = savedLeague;
        this.loadLeague();
      } else {
        this.renderLeagueChooser();
      }
    } catch (e) {
      console.error("Failed to check config:", e);
    }
  }

  // First visit on this device: ask for a league id. Whatever gets loaded
  // is saved, so this shows at most once.
  renderLeagueChooser() {
    const el = document.getElementById("leagueChooser");
    if (!el) return;
    el.classList.remove("hidden");
    // Chooser-only view: tabs and content stay hidden until a league is picked
    document.body.classList.add("choosing-league");
    el.innerHTML = `
      <div class="chooser-card">
        <h2>Enter your league ID</h2>
        <p class="chooser-hint">
          Find it in the network requests on draft.premierleague.com, or ask
          whoever runs your league
        </p>
        <div class="chooser-custom">
          <input type="text" id="chooserLeagueId" placeholder="League ID" />
          <button class="btn btn-primary chooser-load-btn">Load</button>
        </div>
      </div>`;
    const customInput = el.querySelector("#chooserLeagueId");
    const loadCustom = () => {
      const id = customInput.value.trim();
      if (!id) return;
      this.leagueInput.value = id;
      this.loadLeague();
    };
    el.querySelector(".chooser-load-btn").addEventListener("click", loadCustom);
    customInput.addEventListener("keydown", (e) => {
      if (e.key === "Enter") loadCustom();
    });
  }

  // Recently used leagues, newest first: [{ id, name }]
  _recentLeagues() {
    try {
      const list = JSON.parse(localStorage.getItem("fpl_recent_leagues"));
      return Array.isArray(list) ? list : [];
    } catch {
      return [];
    }
  }

  _rememberLeague(id, name) {
    const list = this._recentLeagues().filter((l) => l.id !== id);
    const prev = this._recentLeagues().find((l) => l.id === id);
    list.unshift({ id, name: name ?? prev?.name ?? null });
    try {
      localStorage.setItem(
        "fpl_recent_leagues",
        JSON.stringify(list.slice(0, 4))
      );
    } catch {}
  }

  // One-tap league switcher built from leagues visited on THIS device -
  // the home league is only pinned first if it was actually loaded here,
  // so guests from other leagues never see it
  renderLeagueChips() {
    if (!this.leagueChips) return;
    const recents = this._recentLeagues();
    const home = recents.find((l) => l.id === this.homeLeagueId);
    const chips = [];
    if (home) chips.push(home);
    chips.push(...recents.filter((l) => l.id !== this.homeLeagueId));

    if (chips.length < 2) {
      this.leagueChips.classList.add("hidden");
      this.leagueChips.innerHTML = "";
      return;
    }
    this.leagueChips.classList.remove("hidden");
    this.leagueChips.innerHTML = chips
      .map((c) => {
        // The active league must be switched away from before removal
        const removable = c.id !== this.leagueId;
        return `
        <button class="league-chip ${
          c.id === this.leagueId ? "active" : ""
        }" data-league-id="${this.escapeHtml(c.id)}">
          ${this.escapeHtml(c.name ?? `League ${c.id}`)}${
          removable
            ? '<span class="chip-remove" title="Remove league">×</span>'
            : ""
        }
        </button>`;
      })
      .join("");
    this.leagueChips.querySelectorAll(".league-chip").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        const id = btn.dataset.leagueId;
        if (e.target.closest(".chip-remove")) {
          this._forgetLeague(id);
          this.renderLeagueChips();
          return;
        }
        if (id === this.leagueId) return;
        this.leagueInput.value = id;
        this.loadLeague();
      });
    });
  }

  _forgetLeague(id) {
    try {
      localStorage.setItem(
        "fpl_recent_leagues",
        JSON.stringify(this._recentLeagues().filter((l) => l.id !== id))
      );
    } catch {}
  }

  async loadLeague() {
    const leagueId = this.leagueInput.value.trim();
    if (!leagueId) {
      this.showError("Please enter a league ID");
      return;
    }
    // Server-side parseInt would silently truncate "3902d2d2" to league 3902
    if (!/^\d+$/.test(leagueId)) {
      this.showError("League ID must be a number");
      return;
    }

    this.leagueId = leagueId;
    // Newer load wins: a slower response for a previously selected league
    // must not overwrite this one's data (chip switching)
    const loadSeq = (this._leagueLoadSeq = (this._leagueLoadSeq ?? 0) + 1);
    document.getElementById("leagueChooser")?.classList.add("hidden");
    document.body.classList.remove("choosing-league");

    this.isHomeLeague =
      !this.homeLeagueId || leagueId === this.homeLeagueId;
    document.body.classList.toggle("guest-league", !this.isHomeLeague);
    // Legacy is home-league only; bounce guests onto Season
    if (!this.isHomeLeague && this.currentStandingsSubTab === "legacy") {
      this.switchStandingsSubTab("season");
    }

    // Reset stats data when loading new league
    this.benchData = null;
    this.benchDataLoaded = false;
    this.predictionsData = null;
    this.predictionsDataLoaded = false;
    this.draftData = null;
    this.draftDataLoaded = false;
    this.raceData = null;
    this.raceDataLoaded = false;
    this.transfersData = null;
    this.transfersDataLoaded = false;
    this.transfersManagerFilter = null;
    this.playerDataCache = {}; // Clear player data cache

    this.showLoading(true);

    try {
      // Load all data in parallel
      const [infoRes, standingsRes, monthlyRes, gwRes] = await Promise.all([
        fetch(`/api/league/${leagueId}/info`),
        fetch(`/api/league/${leagueId}/standings`),
        fetch(`/api/league/${leagueId}/monthly`),
        fetch("/api/gameweek/current"),
      ]);

      // Check for errors - surface the server's message when it has one
      // (e.g. "FPL is updating" during the yearly reset)
      if (!infoRes.ok || !standingsRes.ok) {
        const failed = standingsRes.ok ? infoRes : standingsRes;
        const body = await failed.json().catch(() => ({}));
        throw new Error(
          body.error ||
            "Failed to load league data. Check if the league ID is correct."
        );
      }

      const [info, standings, monthly, gwData] = await Promise.all([
        infoRes.json(),
        standingsRes.json(),
        monthlyRes.json(),
        gwRes.json(),
      ]);

      if (loadSeq !== this._leagueLoadSeq) return;

      // Update UI
      this.leagueName.textContent = info.name;
      this.currentGw.textContent = `GW ${gwData.current_gameweek || "-"}`;
      this.leagueInfo.classList.remove("hidden");

      // Persist the league only now - a failed load must not leave a
      // broken chip or a broken saved league behind
      try {
        localStorage.setItem("fpl_league_id", this.leagueId);
      } catch {}
      this._rememberLeague(this.leagueId, info.name);
      this.renderLeagueChips();

      this.standingsData = standings;
      this.monthlyData = monthly;

      this.renderStandings();
      this.renderMonthly();

      // Player data cache is already cleared above (line 541)

    } catch (error) {
      if (loadSeq !== this._leagueLoadSeq) return;
      this.showError(error.message);
    } finally {
      if (loadSeq === this._leagueLoadSeq) {
        this.showLoading(false);
        // Runs even when the league fails to load (e.g. FPL updating) so
        // league-independent tabs like Games and Player Data still work
        this.loadCurrentTabData();
      }
    }
  }

  loadCurrentTabData() {
    // Trigger data loading based on current tab/subtab
    if (this.currentTab === "games") {
      this.loadGamesData();
    }
    if (
      this.currentTab === "standings" &&
      this.currentStandingsSubTab === "race" &&
      !this.raceDataLoaded
    ) {
      this.loadRaceData();
    }
    if (this.currentTab === "stats") {
      this.loadStatsSubTabData(this.currentStatsSubTab);
    }
    if (this.currentTab === "live") {
      this.initLiveTab();
    }
  }

  loadStatsSubTabData(subTabName) {
    if (subTabName === "playerdata") {
      this.loadPlayerData();
    }
    if (
      subTabName === "teamep" &&
      !this.predictionsDataLoaded &&
      this.leagueId
    ) {
      this.loadTeamPredictionsData();
    }
    if (subTabName === "inform" && !this.inFormDataLoaded) {
      this.loadInFormData();
    }
    if (subTabName === "fixtures" && !this.fixturesDataLoaded) {
      this.loadFixturesData();
    }
    if (subTabName === "bench" && !this.benchDataLoaded && this.leagueId) {
      this.loadBenchData();
    }
    if (subTabName === "draft" && !this.draftDataLoaded && this.leagueId) {
      this.loadDraftData();
    }
    if (
      subTabName === "transfers" &&
      !this.transfersDataLoaded &&
      this.leagueId
    ) {
      this.loadTransfersData();
    }
  }

  // Shared shape of the tab loaders: spinner into the container, one GET,
  // hand the payload to onData, and on any failure an error state in the
  // same container. `httpError` overrides the message thrown for a non-ok
  // response (defaults to errorLabel). The caller keeps its own
  // already-loaded guard, so this always fetches.
  async _fetchTabData({
    container,
    loadingText,
    url,
    errorLabel,
    httpError,
    onData,
  }) {
    container.innerHTML = `
      <div class="loading-stats">
        <div class="spinner-small"></div>
        <p>${loadingText}</p>
      </div>
    `;

    try {
      const response = await fetch(url);
      if (!response.ok) {
        throw new Error(httpError ? httpError(response) : errorLabel);
      }

      onData(await response.json());
    } catch (error) {
      container.innerHTML = `
        <p class="empty-state error-state">${errorLabel}: ${error.message}</p>
      `;
    }
  }

  async loadBenchData() {
    if (this.benchDataLoaded || !this.leagueId) return;

    await this._fetchTabData({
      container: this.benchStatsContainer,
      loadingText: "Loading bench statistics... This may take a moment.",
      url: `/api/league/${this.leagueId}/bench`,
      errorLabel: "Failed to load bench statistics",
      onData: (data) => {
        this.benchData = data;
        this.benchDataLoaded = true;
        this.renderBenchStats();
      },
    });
  }

  async loadDraftData() {
    if (this.draftDataLoaded || !this.leagueId) return;

    await this._fetchTabData({
      container: this.draftContainer,
      loadingText: "Loading draft recap...",
      url: `/api/league/${this.leagueId}/draft`,
      errorLabel: "Failed to load draft recap",
      onData: (data) => {
        this.draftData = data;
        this.draftDataLoaded = true;
        this.renderDraftRecap();
      },
    });
  }

  renderDraftRecap() {
    if (!this.draftData || !this.draftData.rounds?.length) {
      this.draftContainer.innerHTML =
        '<p class="empty-state">No draft data available</p>';
      return;
    }

    this.draftContainer.innerHTML = this.buildDraftRecapHtml(this.draftData);
  }

  // Builds the draft recap markup for any season's data - used by the
  // Draft tab and the Legacy season recap
  buildDraftRecapHtml(draftData) {
    const { managers, steals, busts, rounds } = draftData;

    // Before GW1 the upstream player totals still hold last season's points,
    // so every points figure here is meaningless until the season is underway.
    const seasonStarted = (draftData.current_gw ?? 0) > 0;

    const bestDraft = [...managers].sort(
      (a, b) => b.total_drafted_points - a.total_drafted_points
    )[0];
    const topSteal = steals[0];
    const topBust = busts[0];

    const summaryCards = !seasonStarted
      ? `
      <div class="draft-summary-grid">
        <div class="draft-summary-card">
          <div class="draft-summary-label">📋 Draft complete</div>
          <div class="draft-summary-detail">
            Points, steals and busts appear once GW1 has been played
          </div>
        </div>
      </div>
    `
      : `
      <div class="draft-summary-grid">
        ${
          !draftData.hindsight_available
            ? `
        <div class="draft-summary-card">
          <div class="draft-summary-label">💎💀 Steals & Busts</div>
          <div class="draft-summary-detail">
            Unlock after GW${draftData.hindsight_from_gw} — once enough of
            the season has been played to judge the picks
          </div>
        </div>`
            : ""
        }
        ${
          topSteal
            ? `
        <div class="draft-summary-card steal">
          <div class="draft-summary-label">💎 Steal of the draft</div>
          <div class="draft-summary-value">${this.escapeHtml(
            topSteal.name
          )}</div>
          <div class="draft-summary-detail">
            Pick #${topSteal.pick} → finished #${topSteal.points_rank} of all
            drafted players (${topSteal.season_points} pts) — ${this.escapeHtml(
                topSteal.manager
              )}
          </div>
        </div>`
            : ""
        }
        ${
          topBust
            ? `
        <div class="draft-summary-card bust">
          <div class="draft-summary-label">💀 Bust of the draft</div>
          <div class="draft-summary-value">${this.escapeHtml(
            topBust.name
          )}</div>
          <div class="draft-summary-detail">
            Pick #${topBust.pick} → finished #${topBust.points_rank} of ${
                rounds.length * managers.length
              } drafted
            (${topBust.season_points} pts) — ${this.escapeHtml(
                topBust.manager
              )}
          </div>
        </div>`
            : ""
        }
        <div class="draft-summary-card">
          <div class="draft-summary-label">🏆 Best draft</div>
          <div class="draft-summary-value">${this.escapeHtml(
            bestDraft.manager
          )}</div>
          <div class="draft-summary-detail">
            ${managers
              .map(
                (m) =>
                  `${this.escapeHtml(m.manager.split(" ")[0])}: ${
                    m.total_drafted_points
                  }`
              )
              .join(" · ")} pts from drafted players
          </div>
        </div>
      </div>
    `;

    const headerCells = managers
      .map(
        (m) => `
        <div class="draft-cell draft-header-cell">
          <span class="draft-manager-name">${this.escapeHtml(m.manager)}</span>
          <span class="draft-team-name">${this.escapeHtml(m.entry_name)}</span>
        </div>`
      )
      .join("");

    const boardRows = rounds
      .map((roundData) => {
        const cells = managers
          .map((m) => {
            const pick = roundData.picks.find(
              (p) => p.entry_id === m.entry_id
            );
            if (!pick) return '<div class="draft-cell"></div>';

            const markers = [
              pick.was_auto ? "🤖" : "",
              pick.is_steal ? "💎" : "",
              pick.is_bust ? "💀" : "",
            ]
              .filter(Boolean)
              .join(" ");

            const cellClass = pick.is_steal
              ? "steal"
              : pick.is_bust
              ? "bust"
              : "";

            return `
              <div class="draft-cell ${cellClass}" title="Pick #${pick.pick}">
                <span class="draft-pick-name">${this.escapeHtml(
                  pick.name
                )} ${markers}</span>
                <span class="draft-pick-meta">
                  <span class="ep-pos pos-${pick.position.toLowerCase()}">${
              pick.position
            }</span>
                  <span class="draft-pick-team">${pick.team}</span>
                  ${
                    seasonStarted
                      ? `<span class="draft-pick-pts">${pick.season_points} pts</span>`
                      : ""
                  }
                </span>
              </div>`;
          })
          .join("");

        return `
          <div class="draft-round-divider">Round ${roundData.round}</div>
          ${cells}
        `;
      })
      .join("");

    return `
      ${summaryCards}
      <div class="draft-board-scroll">
        <div class="draft-board" style="grid-template-columns: repeat(${managers.length}, minmax(150px, 1fr));">
          ${headerCells}
          ${boardRows}
        </div>
      </div>
    `;
  }

  async loadRaceData() {
    if (this.raceDataLoaded || !this.leagueId) return;

    await this._fetchTabData({
      container: this.raceContainer,
      loadingText: "Loading season race...",
      url: `/api/league/${this.leagueId}/story`,
      errorLabel: "Failed to load season race",
      onData: (data) => {
        this.raceData = data;
        this.raceDataLoaded = true;
        this.renderRace();
      },
    });
  }

  // Fixed per-entry palette (validated for CVD + dark surface contrast)
  // Draft leagues allow up to 8 managers - one distinct color each
  static RACE_COLORS = [
    "#059669",
    "#d97706",
    "#7c3aed",
    "#db2777",
    "#0284c7",
    "#ca8a04",
    "#dc2626",
    "#4b5563",
  ];

  raceSeriesColor(series) {
    return FPLDraftApp.RACE_COLORS[
      series.color_index % FPLDraftApp.RACE_COLORS.length
    ];
  }

  renderRace() {
    if (!this.raceData || !this.raceData.series?.length) {
      this.raceContainer.innerHTML =
        '<p class="empty-state">No race data available</p>';
      return;
    }

    if (!this.raceData.gws?.length) {
      this.raceContainer.innerHTML =
        '<p class="empty-state">The race starts once GW1 has been played</p>';
      return;
    }

    this.raceContainer.innerHTML = this.buildRaceView(this.raceData, "total");
    this.wireRaceView(this.raceContainer, this.raceData);
  }

  // Builds the complete race section (toggle + chart + records) for any
  // season's data - used by the live Race tab and the Legacy season recap
  buildRaceView(raceData, mode) {
    const legend = raceData.series
      .map(
        (s) => `
        <span class="legend-chip">
          <span class="legend-dot" style="background:${this.raceSeriesColor(
            s
          )}"></span>
          ${this.escapeHtml(s.manager)}
        </span>`
      )
      .join("");

    return `
      <div class="race-view" data-race-mode="${mode}">
        <div class="race-controls">
          <div class="race-toggle">
            <button class="race-toggle-btn ${
              mode === "total" ? "active" : ""
            }" data-race-mode="total">Total points</button>
            <button class="race-toggle-btn ${
              mode === "gap" ? "active" : ""
            }" data-race-mode="gap">Gap to leader</button>
          </div>
          <div class="race-legend">${legend}</div>
        </div>
        <div class="race-chart-wrap">
          ${this.renderRaceChart(raceData, mode)}
          <div class="race-tooltip hidden"></div>
        </div>
        ${this.renderRaceRecords(raceData)}
      </div>
    `;
  }

  wireRaceView(rootEl, raceData) {
    const view = rootEl.querySelector(".race-view");
    if (!view) return;

    view.querySelectorAll(".race-toggle-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        const mode = btn.dataset.raceMode;
        if (view.dataset.raceMode === mode) return;
        view.dataset.raceMode = mode;
        view
          .querySelectorAll(".race-toggle-btn")
          .forEach((b) => b.classList.toggle("active", b === btn));
        view.querySelector(".race-chart-wrap").innerHTML = `
          ${this.renderRaceChart(raceData, mode)}
          <div class="race-tooltip hidden"></div>
        `;
        this.wireRaceHover(view, raceData);
      });
    });

    this.wireRaceHover(view, raceData);
  }

  renderRaceChart(raceData, mode) {
    const { gws, series } = raceData;

    const { W, H, M } = RACE_GEOM;
    const plotW = W - M.left - M.right;
    const plotH = H - M.top - M.bottom;

    // Values per mode: cumulative totals, or deficit to the leader (<= 0)
    const leaderAt = gws.map((_, i) =>
      Math.max(...series.map((s) => s.cumulative[i]))
    );
    const valueAt = (s, i) =>
      mode === "total" ? s.cumulative[i] : s.cumulative[i] - leaderAt[i];

    let minV = Infinity;
    let maxV = -Infinity;
    for (const s of series) {
      gws.forEach((_, i) => {
        const v = valueAt(s, i);
        if (v < minV) minV = v;
        if (v > maxV) maxV = v;
      });
    }
    if (mode === "total") minV = 0;
    if (mode === "gap") maxV = 0;
    if (minV === maxV) maxV = minV + 1;

    const x = (i) => M.left + (i / (gws.length - 1 || 1)) * plotW;
    const y = (v) => M.top + (1 - (v - minV) / (maxV - minV)) * plotH;

    // ~5 y ticks on round values
    const rawStep = (maxV - minV) / 4;
    const magnitude = Math.pow(10, Math.floor(Math.log10(rawStep)));
    const step =
      [1, 2, 2.5, 5, 10]
        .map((m) => m * magnitude)
        .find((s) => s >= rawStep) ?? rawStep;
    const yTicks = [];
    for (let v = Math.ceil(minV / step) * step; v <= maxV; v += step) {
      yTicks.push(Math.round(v));
    }

    const gridLines = yTicks
      .map(
        (v) => `
        <line x1="${M.left}" y1="${y(v)}" x2="${W - M.right}" y2="${y(
          v
        )}" class="race-grid" />
        <text x="${M.left - 8}" y="${y(v) + 4}" class="race-axis-label" text-anchor="end">${v}</text>`
      )
      .join("");

    const xTickGws = gws.filter(
      (gw) => gw === 1 || gw % 5 === 0 || gw === gws.length
    );
    const xLabels = xTickGws
      .map(
        (gw) => `
        <text x="${x(gw - 1)}" y="${
          H - M.bottom + 20
        }" class="race-axis-label" text-anchor="middle">${gw}</text>`
      )
      .join("");

    const lines = series
      .map((s) => {
        const points = gws
          .map((_, i) => `${x(i).toFixed(1)},${y(valueAt(s, i)).toFixed(1)}`)
          .join(" ");
        return `<polyline points="${points}" fill="none" stroke="${this.raceSeriesColor(
          s
        )}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round" />`;
      })
      .join("");

    // Direct labels at line ends, nudged apart if they collide
    const lastIdx = gws.length - 1;
    const labelTargets = series
      .map((s) => ({
        series: s,
        y: y(valueAt(s, lastIdx)),
        value: valueAt(s, lastIdx),
      }))
      .sort((a, b) => a.y - b.y);
    for (let i = 1; i < labelTargets.length; i++) {
      if (labelTargets[i].y - labelTargets[i - 1].y < 16) {
        labelTargets[i].y = labelTargets[i - 1].y + 16;
      }
    }
    const endLabels = labelTargets
      .map(
        (t) => `
        <circle cx="${x(lastIdx)}" cy="${y(
          valueAt(t.series, lastIdx)
        ).toFixed(1)}" r="3.5" fill="${this.raceSeriesColor(t.series)}" />
        <text x="${x(lastIdx) + 10}" y="${t.y + 4}" class="race-end-label">
          ${this.escapeHtml(t.series.manager.split(" ")[0])} ${t.value}
        </text>`
      )
      .join("");

    // Invisible hover columns + crosshair + hover dots
    const colW = plotW / (gws.length - 1 || 1);
    const hoverColumns = gws
      .map((gw, i) => {
        const cx = x(i);
        const rectX = i === 0 ? M.left : cx - colW / 2;
        const rectW =
          i === 0 || i === gws.length - 1 ? colW / 2 : colW;
        return `<rect x="${rectX.toFixed(1)}" y="${M.top}" width="${rectW.toFixed(
          1
        )}" height="${plotH}" fill="transparent" class="race-hover-col" data-gw-index="${i}" />`;
      })
      .join("");

    const hoverDots = series
      .map(
        (s) => `
        <circle r="4" class="race-hover-dot hidden" data-series="${
          s.entry_id
        }" fill="${this.raceSeriesColor(
          s
        )}" stroke="var(--bg-card)" stroke-width="2" />`
      )
      .join("");

    return `
      <svg viewBox="0 0 ${W} ${H}" class="race-chart" role="img"
           aria-label="Cumulative points race chart">
        ${gridLines}
        ${xLabels}
        <text x="${M.left + plotW / 2}" y="${
      H - 2
    }" class="race-axis-label" text-anchor="middle">Gameweek</text>
        <line x1="0" y1="${M.top}" x2="0" y2="${
      M.top + plotH
    }" class="race-crosshair hidden" />
        ${lines}
        ${endLabels}
        ${hoverDots}
        ${hoverColumns}
      </svg>
    `;
  }

  renderRaceRecords(raceData) {
    const r = raceData.records ?? {};
    const cards = [];

    if (r.highest_gw) {
      cards.push({
        label: "🔥 Highest gameweek",
        value: `${r.highest_gw.points} pts`,
        detail: `${r.highest_gw.manager} · GW${r.highest_gw.gw}`,
      });
    }
    if (r.lowest_gw) {
      cards.push({
        label: "🥶 Lowest gameweek",
        value: `${r.lowest_gw.points} pts`,
        detail: `${r.lowest_gw.manager} · GW${r.lowest_gw.gw}`,
      });
    }
    if (r.weeks_at_top?.length) {
      cards.push({
        label: "👑 Weeks at #1",
        value: `${r.weeks_at_top[0].manager.split(" ")[0]} — ${
          r.weeks_at_top[0].count
        }`,
        detail: r.weeks_at_top
          .map((w) => `${w.manager.split(" ")[0]}: ${w.count}`)
          .join(" · "),
      });
    }
    if (r.longest_streak) {
      cards.push({
        label: "📈 Longest GW-win streak",
        value: `${r.longest_streak.length} in a row`,
        detail: `${r.longest_streak.manager} · GW${r.longest_streak.start_gw}–${r.longest_streak.end_gw}`,
      });
    }
    if (r.biggest_lead) {
      cards.push({
        label: "🚀 Biggest lead",
        value: `${r.biggest_lead.gap} pts`,
        detail: `${r.biggest_lead.manager} · GW${r.biggest_lead.gw}`,
      });
    }
    if (r.best_month) {
      cards.push({
        label: "📅 Best month",
        value: `${r.best_month.points} pts`,
        detail: `${r.best_month.manager} · ${r.best_month.month_name}`,
      });
    }

    if (!cards.length) return "";

    return `
      <div class="race-records-grid">
        ${cards
          .map(
            (c) => `
          <div class="record-card">
            <div class="record-label">${c.label}</div>
            <div class="record-value">${this.escapeHtml(c.value)}</div>
            <div class="record-detail">${this.escapeHtml(c.detail)}</div>
          </div>`
          )
          .join("")}
      </div>
    `;
  }

  wireRaceHover(view, raceData) {
    const wrap = view.querySelector(".race-chart-wrap");
    const svg = wrap?.querySelector(".race-chart");
    const tooltip = wrap?.querySelector(".race-tooltip");
    const crosshair = svg?.querySelector(".race-crosshair");

    // The chart is re-wired on every render, toggle and legacy recap open;
    // without this the document-level listener from each wiring would
    // outlive its chart and accumulate for the whole session.
    this._raceHoverAbort?.abort();
    this._raceHoverAbort = new AbortController();
    const { signal } = this._raceHoverAbort;

    if (!wrap || !svg || !tooltip || !crosshair) return;

    const { gws, series } = raceData;
    const mode = view.dataset.raceMode;
    const leaderAt = gws.map((_, i) =>
      Math.max(...series.map((s) => s.cumulative[i]))
    );

    const { W, H, M } = RACE_GEOM;
    const plotW = W - M.left - M.right;
    const plotH = H - M.top - M.bottom;

    const showGw = (i, colRect) => {
      const rows = series
        .map((s) => ({
          series: s,
          value:
            mode === "total"
              ? s.cumulative[i]
              : s.cumulative[i] - leaderAt[i],
          gwPoints: s.gw_points[i],
        }))
        .sort((a, b) => b.value - a.value);

      tooltip.innerHTML = `
        <div class="race-tooltip-title">Gameweek ${gws[i]}</div>
        ${rows
          .map(
            (row) => `
          <div class="race-tooltip-row">
            <span class="legend-dot" style="background:${this.raceSeriesColor(
              row.series
            )}"></span>
            <span class="race-tooltip-name">${this.escapeHtml(
              row.series.manager.split(" ")[0]
            )}</span>
            <span class="race-tooltip-value">${row.value}</span>
            <span class="race-tooltip-gw-pts">(+${row.gwPoints})</span>
          </div>`
          )
          .join("")}
      `;
      tooltip.classList.remove("hidden");

      // Position tooltip near the hovered column, clamped to the wrapper
      const wrapRect = wrap.getBoundingClientRect();
      const colBox = colRect.getBoundingClientRect();
      let left = colBox.left - wrapRect.left + colBox.width / 2 + 12;
      if (left + tooltip.offsetWidth > wrapRect.width - 8) {
        left = colBox.left - wrapRect.left - tooltip.offsetWidth - 12;
      }
      tooltip.style.left = `${Math.max(8, left)}px`;
      tooltip.style.top = "24px";

      // Crosshair + dots in SVG coordinates
      const svgX = M.left + (i / (gws.length - 1 || 1)) * plotW;
      crosshair.setAttribute("x1", svgX);
      crosshair.setAttribute("x2", svgX);
      crosshair.classList.remove("hidden");

      svg.querySelectorAll(".race-hover-dot").forEach((dot) => {
        const s = series.find(
          (sr) => String(sr.entry_id) === dot.dataset.series
        );
        if (!s) return;
        const minMax = this._raceDomain(raceData, mode);
        const v =
          mode === "total" ? s.cumulative[i] : s.cumulative[i] - leaderAt[i];
        const yPos =
          M.top + (1 - (v - minMax.min) / (minMax.max - minMax.min)) * plotH;
        dot.setAttribute("cx", svgX);
        dot.setAttribute("cy", yPos);
        dot.classList.remove("hidden");
      });
    };

    const hide = () => {
      tooltip.classList.add("hidden");
      crosshair.classList.add("hidden");
      svg
        .querySelectorAll(".race-hover-dot")
        .forEach((dot) => dot.classList.add("hidden"));
    };

    svg.querySelectorAll(".race-hover-col").forEach((col) => {
      const i = parseInt(col.dataset.gwIndex, 10);
      col.addEventListener("mouseenter", () => showGw(i, col));
      col.addEventListener("click", (e) => {
        e.stopPropagation();
        showGw(i, col);
      });
    });
    svg.addEventListener("mouseleave", hide);
    document.addEventListener(
      "click",
      (e) => {
        if (!wrap.contains(e.target)) hide();
      },
      { signal }
    );
  }

  _raceDomain(raceData, mode) {
    const { gws, series } = raceData;
    const leaderAt = gws.map((_, i) =>
      Math.max(...series.map((s) => s.cumulative[i]))
    );
    let min = Infinity;
    let max = -Infinity;
    for (const s of series) {
      gws.forEach((_, i) => {
        const v =
          mode === "total" ? s.cumulative[i] : s.cumulative[i] - leaderAt[i];
        if (v < min) min = v;
        if (v > max) max = v;
      });
    }
    if (mode === "total") min = 0;
    if (mode === "gap") max = 0;
    if (min === max) max = min + 1;
    return { min, max };
  }

  async loadTransfersData() {
    if (this.transfersDataLoaded || !this.leagueId) return;

    await this._fetchTabData({
      container: this.transfersContainer,
      loadingText: "Loading transfer history... This may take a moment.",
      url: `/api/league/${this.leagueId}/transactions`,
      errorLabel: "Failed to load transfer history",
      onData: (data) => {
        this.transfersData = data;
        this.transfersDataLoaded = true;
        this.renderTransfers();
      },
    });
  }

  // Builds the transfers summary (highlight cards + per-manager table) for
  // any season's data - used by the Transfers tab and the Legacy season recap
  buildTransfersSummaryHtml(transfersData) {
    const { managers, best_pickups, worst_drops } = transfersData;
    const bestPickup = best_pickups[0];
    const worstDrop = worst_drops[0];
    const mostActive = managers[0];

    const summaryCards = `
      <div class="draft-summary-grid">
        ${
          bestPickup
            ? `
        <div class="draft-summary-card steal">
          <div class="draft-summary-label">💎 Best pickup</div>
          <div class="draft-summary-value">${this.escapeHtml(
            bestPickup.player_in.name
          )}</div>
          <div class="draft-summary-detail">
            +${bestPickup.net_gain} pts vs ${this.escapeHtml(
                bestPickup.player_out.name
              )} (GW${bestPickup.start_gw}–${bestPickup.end_gw}) — ${this.escapeHtml(
                bestPickup.manager
              )}
          </div>
        </div>`
            : ""
        }
        ${
          worstDrop
            ? `
        <div class="draft-summary-card bust">
          <div class="draft-summary-label">💀 Worst drop</div>
          <div class="draft-summary-value">${this.escapeHtml(
            worstDrop.player_out.name
          )}</div>
          <div class="draft-summary-detail">
            ${worstDrop.points_after_drop} pts after being dropped in GW${
                worstDrop.gw
              } — ${this.escapeHtml(worstDrop.manager)}
          </div>
        </div>`
            : ""
        }
        <div class="draft-summary-card">
          <div class="draft-summary-label">🔄 Most active</div>
          <div class="draft-summary-value">${this.escapeHtml(
            mostActive.manager
          )}</div>
          <div class="draft-summary-detail">
            ${managers
              .map(
                (m) =>
                  `${this.escapeHtml(m.manager.split(" ")[0])}: ${
                    m.total_moves
                  }`
              )
              .join(" · ")} moves
          </div>
        </div>
      </div>
    `;

    const managersTable = `
      <div class="table-container">
        <table class="transfers-table">
          <thead>
            <tr>
              <th>Manager</th>
              <th class="col-num">Moves</th>
              <th class="col-num">Accepted</th>
              <th class="col-num">Waiver %</th>
              <th class="col-num">Net gain</th>
            </tr>
          </thead>
          <tbody>
            ${managers
              .map(
                (m) => `
              <tr>
                <td><div class="team-name">${this.escapeHtml(
                  m.manager
                )}</div></td>
                <td class="col-num">${m.total_moves}</td>
                <td class="col-num">${m.accepted}</td>
                <td class="col-num">${
                  m.waiver_success_rate !== null
                    ? m.waiver_success_rate + "%"
                    : "—"
                }</td>
                <td class="col-num net-gain ${
                  m.total_net_gain >= 0 ? "positive" : "negative"
                }">${m.total_net_gain >= 0 ? "+" : ""}${m.total_net_gain}</td>
              </tr>`
              )
              .join("")}
          </tbody>
        </table>
      </div>
    `;

    return `${summaryCards}${managersTable}`;
  }

  renderTransfers() {
    if (!this.transfersData || !this.transfersData.feed?.length) {
      this.transfersContainer.innerHTML =
        '<p class="empty-state">No transfers made in this league yet</p>';
      return;
    }

    const { managers } = this.transfersData;

    const filterChips = `
      <div class="manager-filter-chips">
        <button class="filter-chip ${
          this.transfersManagerFilter === null ? "active" : ""
        }" data-manager-filter="all">All</button>
        ${managers
          .map(
            (m) => `
          <button class="filter-chip ${
            this.transfersManagerFilter === m.entry_id ? "active" : ""
          }" data-manager-filter="${m.entry_id}">${this.escapeHtml(
              m.manager.split(" ")[0]
            )}</button>`
          )
          .join("")}
      </div>
    `;

    this.transfersContainer.innerHTML = `
      ${this.buildTransfersSummaryHtml(this.transfersData)}
      ${filterChips}
      <div id="transfersFeed">${this.renderTransfersFeed()}</div>
    `;

    this.transfersContainer
      .querySelectorAll(".filter-chip")
      .forEach((chip) => {
        chip.addEventListener("click", () => {
          const value = chip.dataset.managerFilter;
          this.transfersManagerFilter =
            value === "all" ? null : parseInt(value, 10);
          this.transfersContainer
            .querySelectorAll(".filter-chip")
            .forEach((c) => c.classList.toggle("active", c === chip));
          document.getElementById("transfersFeed").innerHTML =
            this.renderTransfersFeed();
        });
      });
  }

  renderTransfersFeed() {
    const feed = this.transfersData.feed.filter(
      (t) =>
        this.transfersManagerFilter === null ||
        t.entry_id === this.transfersManagerFilter
    );

    if (!feed.length) {
      return '<p class="empty-state">No transfers for this manager</p>';
    }

    // Group by gameweek, newest first
    const groups = [];
    const groupByGw = {};
    for (const item of feed) {
      if (!groupByGw[item.gw]) {
        groupByGw[item.gw] = { gw: item.gw, items: [] };
        groups.push(groupByGw[item.gw]);
      }
      groupByGw[item.gw].items.push(item);
    }
    groups.sort((a, b) => b.gw - a.gw);

    return groups
      .map(
        (group) => `
      <div class="transfer-gw-group">
        <div class="transfer-gw-header">Gameweek ${group.gw}</div>
        ${group.items
          .map(
            (t) => `
          <div class="transfer-item ${t.accepted ? "" : "transfer-denied"}">
            <div class="transfer-item-header">
              <span class="transfer-manager">${this.escapeHtml(
                t.manager.split(" ")[0]
              )}</span>
              <span class="kind-badge ${
                t.kind === "w" ? "kind-waiver" : "kind-fa"
              }">${t.kind === "w" ? "W" : "FA"}</span>
              ${
                t.accepted
                  ? t.net_gain !== null
                    ? `<span class="net-gain ${
                        t.net_gain >= 0 ? "positive" : "negative"
                      }">${t.net_gain >= 0 ? "+" : ""}${t.net_gain}</span>`
                    : ""
                  : '<span class="transfer-denied-label">Denied</span>'
              }
            </div>
            <div class="transfer-moves">
              <span class="transfer-in">⬆ ${this.escapeHtml(
                t.player_in.name
              )} <span class="transfer-player-meta">${
              t.player_in.position
            } · ${t.player_in.team}</span></span>
              <span class="transfer-out">⬇ ${this.escapeHtml(
                t.player_out.name
              )} <span class="transfer-player-meta">${
              t.player_out.position
            } · ${t.player_out.team}</span></span>
            </div>
          </div>`
          )
          .join("")}
      </div>`
      )
      .join("");
  }

  renderStandings() {
    if (!this.standingsData || !this.standingsData.length) {
      this.standingsBody.innerHTML =
        '<tr class="loading-row"><td colspan="6">No standings data available</td></tr>';
      return;
    }

    const seasonCash = this.computeSeasonCash();

    this.standingsBody.innerHTML = this.standingsData
      .map((entry) => {
        const movementIcon = this.getMovementIcon(entry.movement);
        const rankClass = this.rankClass(entry.rank);
        const cash = seasonCash[entry.entry_id] ?? 0;

        return `
                <tr class="${rankClass}">
                    <td>
                        <div class="rank-cell">
                            <span class="rank-number">${entry.rank}</span>
                            <span class="movement ${
                              entry.movement
                            }">${movementIcon}</span>
                        </div>
                    </td>
                    <td>
                        <div class="team-name">${this.escapeHtml(
                          entry.entry_name
                        )}</div>
                    </td>
                    <td>
                        <div class="manager-name">${this.escapeHtml(
                          entry.player_name
                        )}</div>
                    </td>
                    <td class="gw-points">${entry.gw_points}</td>
                    <td class="total-points">${entry.total_points}</td>
                    <td class="cash-cell ${this.cashClass(
                      cash
                    )}">${this.formatCash(cash)}</td>
                </tr>
            `;
      })
      .join("");
  }

  computeSeasonCash() {
    const byEntry = {};
    const add = (id, amount) =>
      (byEntry[id] = (byEntry[id] ?? 0) + amount);

    for (const month of this.monthlyData ?? []) {
      const complete = month.total_gws > 0 && month.played_gws >= month.total_gws;
      if (!complete) continue;
      for (const e of month.entries) add(e.entry_id, this.monthCash(month, e));
    }

    // Per-entry gameweek points, collected from the monthly breakdown
    const gwPoints = {};
    const meta = {};
    for (const month of this.monthlyData ?? []) {
      for (const e of month.entries) {
        meta[e.entry_id] = e;
        for (const g of e.gameweeks ?? []) {
          (gwPoints[e.entry_id] ??= {})[g.gw] = g.points;
        }
      }
    }

    // Last GW that FPL has finalized. The in-progress GW already appears in
    // `gameweeks` (live points), but played_gws only counts finalized GWs,
    // so the first played_gws of each month's GW list are the settled ones.
    let lastFinalizedGw = 0;
    for (const month of this.monthlyData ?? []) {
      const monthGws = [
        ...new Set(
          month.entries.flatMap((e) => (e.gameweeks ?? []).map((g) => g.gw))
        ),
      ].sort((a, b) => a - b);
      for (const gw of monthGws.slice(0, month.played_gws ?? 0)) {
        if (gw > lastFinalizedGw) lastFinalizedGw = gw;
      }
    }

    // Ties go to whoever scored more in the period's last GW, then the one
    // before it, and so on.
    const settleBig = (throughGw) => {
      if (lastFinalizedGw < throughGw) return; // period not finished yet
      Object.keys(meta)
        .map((id) => {
          let points = 0;
          for (let gw = 1; gw <= throughGw; gw++) points += gwPoints[id]?.[gw] ?? 0;
          return { id, points };
        })
        .sort((a, b) => {
          if (b.points !== a.points) return b.points - a.points;
          for (let gw = throughGw; gw >= 1; gw--) {
            const diff = (gwPoints[b.id]?.[gw] ?? 0) - (gwPoints[a.id]?.[gw] ?? 0);
            if (diff) return diff;
          }
          return 0;
        })
        .forEach((row, i) => add(row.id, BIG_CASH_BY_RANK[i + 1] ?? 0));
    };
    settleBig(MID_SEASON_GW); // standings after GW19 (halfway)
    settleBig(LAST_GW); // final season standings

    return byEntry;
  }

  monthCash(month, entry) {
    const override = this.isHomeLeague
      ? MONTH_CASH_OVERRIDES[month.month_key]
      : null;
    return override?.[entry.entry_id] ?? CASH_BY_RANK[entry.rank] ?? 0;
  }

  rankClass(rank) {
    return rank <= 3 ? `rank-${rank}` : "";
  }

  formatCash(amount) {
    if (!amount) return "–";
    const sign = amount > 0 ? "+" : "−";
    return sign + Math.abs(amount).toLocaleString("sr-RS");
  }

  cashClass(amount) {
    if (!amount) return "zero";
    return amount > 0 ? "pos" : "neg";
  }

  renderLegacy() {
    if (!LEGACY_SEASONS.length) {
      this.legacyContainer.innerHTML =
        '<p class="empty-state">No past seasons yet</p>';
      return;
    }

    const medals = { 2: "🥈", 3: "🥉" };

    this.legacyContainer.innerHTML = `
      <div class="legacy-grid">
        ${LEGACY_SEASONS.map((seasonData, idx) => {
          const champion = seasonData.podium.find((e) => e.rank === 1);
          const runnersUp = seasonData.podium.filter((e) => e.rank > 1);
          const clickable = Boolean(seasonData.data);

          return `
            <div class="legacy-card ${
              clickable ? "legacy-card-clickable" : ""
            }" ${clickable ? `data-season-index="${idx}"` : ""}>
              <div class="legacy-season">${this.escapeHtml(
                seasonData.season
              )}</div>
              <div class="legacy-champion">
                <div class="legacy-trophy">🏆</div>
                <div class="legacy-champion-name">${this.escapeHtml(
                  champion?.manager ?? "-"
                )}</div>
                <div class="legacy-champion-label">Champion</div>
              </div>
              <div class="legacy-runners-up">
                ${runnersUp
                  .map(
                    (entry) => `
                  <div class="legacy-runner-up">
                    <span class="legacy-medal">${
                      medals[entry.rank] ?? entry.rank
                    }</span>
                    <span class="legacy-runner-name">${this.escapeHtml(
                      entry.manager
                    )}</span>
                  </div>
                `
                  )
                  .join("")}
              </div>
              ${
                clickable
                  ? '<div class="legacy-view-hint">View full recap ›</div>'
                  : '<div class="legacy-no-data">No detailed data</div>'
              }
            </div>
          `;
        }).join("")}
      </div>
    `;

    this.legacyContainer
      .querySelectorAll(".legacy-card-clickable")
      .forEach((card) => {
        card.addEventListener("click", () => {
          const season = LEGACY_SEASONS[parseInt(card.dataset.seasonIndex, 10)];
          if (season) this.openLegacySeason(season);
        });
      });
  }

  async openLegacySeason(seasonData) {
    this.legacyContainer.innerHTML = `
      <div class="loading-stats">
        <div class="spinner-small"></div>
        <p>Loading ${this.escapeHtml(seasonData.season)} recap...</p>
      </div>
    `;

    try {
      const response = await fetch(seasonData.data);
      if (!response.ok) throw new Error("Snapshot not found");
      const snap = await response.json();

      const champion = seasonData.podium.find((e) => e.rank === 1);

      this.legacyContainer.innerHTML = `
        <div class="legacy-detail">
          <div class="legacy-detail-header">
            <button class="legacy-back-btn" id="legacyBackBtn">‹ All seasons</button>
            <div class="legacy-detail-title">
              <span class="legacy-detail-season">${this.escapeHtml(
                seasonData.season
              )}</span>
              <span class="legacy-detail-champion">🏆 ${this.escapeHtml(
                champion?.manager ?? "-"
              )}</span>
            </div>
          </div>
          ${
            snap.story?.series?.length
              ? `
          <div class="card legacy-detail-card">
            <div class="card-header"><h3>Season Race</h3></div>
            ${this.buildRaceView(snap.story, "total")}
          </div>`
              : ""
          }
          ${
            snap.draft?.rounds?.length
              ? `
          <div class="card legacy-detail-card">
            <div class="card-header"><h3>Draft Recap</h3></div>
            ${this.buildDraftRecapHtml(snap.draft)}
          </div>`
              : ""
          }
          ${
            snap.transfers?.managers?.length
              ? `
          <div class="card legacy-detail-card">
            <div class="card-header"><h3>Transfers</h3></div>
            ${this.buildTransfersSummaryHtml(snap.transfers)}
          </div>`
              : ""
          }
        </div>
      `;

      if (snap.story?.series?.length) {
        this.wireRaceView(this.legacyContainer, snap.story);
      }
      document
        .getElementById("legacyBackBtn")
        .addEventListener("click", () => this.renderLegacy());
    } catch (error) {
      this.legacyContainer.innerHTML = `
        <p class="empty-state error-state">
          Failed to load season recap: ${error.message}
        </p>
        <button class="legacy-back-btn" onclick="app.renderLegacy()">‹ All seasons</button>
      `;
    }
  }

  async loadGamesData(gw = null) {
    // Serve non-current gameweeks from the client cache (current GW stays live)
    if (gw && this.gamesCache[gw]) {
      this.gamesData = this.gamesCache[gw];
      this.selectedGw = this.gamesData.selected_gw;
      this.renderGames();
      this.renderDeadlines();
      return;
    }

    this.gamesContainer.innerHTML = `
      <div class="loading-stats">
        <div class="spinner-small"></div>
        <p>Loading fixtures...</p>
      </div>
    `;

    try {
      const url = gw ? `/api/games/${gw}` : "/api/games";
      const response = await fetch(url);
      if (!response.ok) throw new Error("Failed to load games");

      this.gamesData = await response.json();
      this.selectedGw = this.gamesData.selected_gw;

      if (this.gamesData.selected_gw !== this.gamesData.current_gw) {
        this.gamesCache[this.gamesData.selected_gw] = this.gamesData;
      }

      this.renderGames();
      this.renderDeadlines();
    } catch (error) {
      this.gamesContainer.innerHTML = `
        <p class="empty-state error-state">Failed to load fixtures: ${error.message}</p>
      `;
    }
  }

  changeGw(delta) {
    const newGw = this.selectedGw + delta;
    if (newGw >= 1 && newGw <= 38) {
      this.loadGamesData(newGw);
    }
  }

  renderGames() {
    if (!this.gamesData || !this.gamesData.schedule) {
      this.gamesContainer.innerHTML =
        '<p class="empty-state">No fixtures available</p>';
      return;
    }

    this.gamesGw.textContent = this.selectedGw;

    // Update nav buttons
    this.prevGwBtn.disabled = this.selectedGw <= 1;
    this.nextGwBtn.disabled = this.selectedGw >= 38;

    const formatTime = (isoString) => {
      if (!isoString) return "TBD";
      const date = new Date(isoString);
      return date.toLocaleTimeString("en-US", {
        hour: "2-digit",
        minute: "2-digit",
        hour12: false,
      });
    };

    const formatDate = (dateStr) => {
      if (dateStr === "TBD") return "Date TBD";
      const date = new Date(dateStr + "T12:00:00");
      return date.toLocaleDateString("en-US", {
        weekday: "long",
        day: "numeric",
        month: "long",
        year: "numeric",
      });
    };

    // Badges keyed by short_name - numeric ids reshuffle every season
    const getBadge = (shortName) => `/static/badges/${shortName}.svg`;

    const html = this.gamesData.schedule
      .map(
        (day) => `
      <div class="games-day">
        <div class="games-date-header">${formatDate(day.date)}</div>
        <div class="games-list">
          ${day.fixtures
            .map((f) => {
              const isFinished = f.finished_provisional || f.finished;
              const isLive = f.started && !isFinished;
              const hasScore = f.home_score !== null && f.away_score !== null;
              // If game has started but scores are still null, show 0-0
              const homeScore = hasScore ? f.home_score : f.started ? 0 : null;
              const awayScore = hasScore ? f.away_score : f.started ? 0 : null;
              const showScore = hasScore || f.started;
              const scoreOrTime = showScore
                ? `<span class="score ${isLive ? "live" : ""}">
                    <span class="score-num">${homeScore}</span>
                    <span class="score-sep"></span>
                    <span class="score-num">${awayScore}</span>
                  </span>`
                : `<span class="kickoff-time">${formatTime(
                    f.kickoff_time
                  )}</span>`;

              const clickable = f.started || isFinished;
              return `
              <div class="game-wrapper">
                <div class="game-row ${isFinished ? "finished" : ""} ${
                isLive ? "live" : ""
              } ${clickable ? "clickable" : ""}" 
                  ${clickable ? `data-fixture-id="${f.id}"` : ""}>
                  <div class="team home">
                    <span class="team-name">${f.home_team_short}</span>
                    <img class="team-badge" src="${getBadge(
                      f.home_team_short
                    )}" alt="${
                f.home_team_short
              }" onerror="this.style.display='none'">
                  </div>
                  <div class="game-center">${scoreOrTime}</div>
                  <div class="team away">
                    <img class="team-badge" src="${getBadge(
                      f.away_team_short
                    )}" alt="${
                f.away_team_short
              }" onerror="this.style.display='none'">
                    <span class="team-name">${f.away_team_short}</span>
                  </div>
                </div>
                <div class="game-stats-container" id="game-stats-${f.id}"></div>
              </div>
            `;
            })
            .join("")}
        </div>
      </div>
    `
      )
      .join("");

    this.gamesContainer.innerHTML = html;
    this.setupGameClickHandlers();
  }

  setupGameClickHandlers() {
    const clickableGames = this.gamesContainer.querySelectorAll(
      ".game-row.clickable"
    );
    clickableGames.forEach((row) => {
      row.addEventListener("click", () => this.toggleGameStats(row));
    });
  }

  async toggleGameStats(row) {
    const fixtureId = row.dataset.fixtureId;
    const statsContainer = document.getElementById(`game-stats-${fixtureId}`);
    if (statsContainer.classList.contains("expanded")) {
      statsContainer.classList.remove("expanded");
      statsContainer.innerHTML = "";
      return;
    }

    // Show loading spinner
    statsContainer.innerHTML =
      '<div class="game-stats-loading"><div class="spinner"></div></div>';
    statsContainer.classList.add("expanded");

    try {
      const response = await fetch(`/api/fixture/${fixtureId}/stats`);
      if (!response.ok) throw new Error("Failed to fetch stats");
      const data = await response.json();

      // Update the score in the game row
      this.updateGameScore(row, data);

      this.renderGameStats(statsContainer, data);
    } catch (error) {
      statsContainer.innerHTML = `<div class="game-stats-error">Failed to load stats</div>`;
    }
  }

  updateGameScore(row, data) {
    // Find the score element in the game row
    const scoreElement = row.querySelector(".game-center");
    if (!scoreElement) return;

    // Check if it's a score display (not a kickoff time)
    const existingScore = scoreElement.querySelector(".score");
    if (!existingScore) return;

    // Update the score with fresh data
    const isLive =
      data.started && !(data.finished_provisional || data.finished);
    const scoreHtml = `
      <span class="score ${isLive ? "live" : ""}">
        <span class="score-num">${data.home_score ?? 0}</span>
        <span class="score-sep"></span>
        <span class="score-num">${data.away_score ?? 0}</span>
      </span>
    `;

    scoreElement.innerHTML = scoreHtml;

    // Update the row's finished state if needed
    if (data.finished_provisional && !row.classList.contains("finished")) {
      row.classList.add("finished");
      row.classList.remove("live");
    } else if (isLive && !row.classList.contains("live")) {
      row.classList.add("live");
    }
  }

  renderGameStats(container, data) {
    const renderStatRow = (stat, label, showValue = false, limit = null) => {
      if (!stat) return "";
      let homeItems = stat.home || [];
      let awayItems = stat.away || [];

      if (homeItems.length === 0 && awayItems.length === 0) return "";

      // Apply limit if specified
      if (limit) {
        homeItems = homeItems.slice(0, limit);
        awayItems = awayItems.slice(0, limit);
      }

      const formatPlayer = (p) =>
        showValue ? `${p.player_name} (${p.value})` : p.player_name;

      const homeHtml = homeItems.map(formatPlayer).join("<br>") || "";
      const awayHtml = awayItems.map(formatPlayer).join("<br>") || "";

      return `
        <div class="stat-section">
          <div class="stat-header">${label}</div>
          <div class="stat-row">
            <div class="stat-home">${homeHtml}</div>
            <div class="stat-divider"></div>
            <div class="stat-away">${awayHtml}</div>
          </div>
        </div>
      `;
    };

    const stats = data.stats;
    let html = '<div class="game-stats">';

    // Show count for goals/assists if more than 1
    const renderWithCount = (stat, label) => {
      if (!stat) return "";
      const homeItems = stat.home || [];
      const awayItems = stat.away || [];
      if (homeItems.length === 0 && awayItems.length === 0) return "";

      const formatPlayer = (p) =>
        p.value > 1 ? `${p.player_name} ×${p.value}` : p.player_name;
      const homeHtml = homeItems.map(formatPlayer).join("<br>") || "";
      const awayHtml = awayItems.map(formatPlayer).join("<br>") || "";

      return `
        <div class="stat-section">
          <div class="stat-header">${label}</div>
          <div class="stat-row">
            <div class="stat-home">${homeHtml}</div>
            <div class="stat-divider"></div>
            <div class="stat-away">${awayHtml}</div>
          </div>
        </div>
      `;
    };

    html += renderWithCount(stats.goals_scored, "Goals Scored");
    html += renderWithCount(stats.assists, "Assists");
    html += renderStatRow(stats.own_goals, "Own Goals");
    html += renderStatRow(stats.yellow_cards, "Yellow Cards");
    html += renderStatRow(stats.red_cards, "Red Cards");
    html += renderStatRow(stats.saves, "Saves", true);
    html += renderStatRow(stats.penalties_saved, "Penalties Saved");
    html += renderStatRow(stats.penalties_missed, "Penalties Missed");
    html += renderStatRow(stats.bps, "Bonus Points System", true, 5);
    html += renderStatRow(stats.bonus, "Bonus Points", true);
    html += renderStatRow(
      stats.defensive_contribution,
      "Defensive Contribution",
      true,
      8
    );

    html += "</div>";

    container.innerHTML = html;
  }

  renderDeadlines() {
    if (!this.gamesData || !this.gamesData.deadlines) {
      this.deadlinesContainer.classList.add("hidden");
      return;
    }

    const { gw_deadline, waivers_deadline, next_gw } = this.gamesData.deadlines;

    const formatDeadline = (isoString) => {
      if (!isoString)
        return { text: "TBD", status: "passed", remaining: "TBD" };
      const date = new Date(isoString);
      const now = new Date();

      const options = {
        weekday: "short",
        month: "short",
        day: "numeric",
        hour: "2-digit",
        minute: "2-digit",
      };
      const formatted = date.toLocaleDateString("en-US", options);

      const diff = date - now;
      if (diff < 0)
        return { text: formatted, status: "passed", remaining: "Passed" };

      const days = Math.floor(diff / (1000 * 60 * 60 * 24));
      const hours = Math.floor(
        (diff % (1000 * 60 * 60 * 24)) / (1000 * 60 * 60)
      );
      const mins = Math.floor((diff % (1000 * 60 * 60)) / (1000 * 60));

      let remaining;
      if (days > 0) {
        remaining = `${days}d ${hours}h`;
      } else if (hours > 0) {
        remaining = `${hours}h ${mins}m`;
      } else {
        remaining = `${mins}m`;
      }

      const status = diff < 1000 * 60 * 60 * 2 ? "urgent" : "upcoming";
      return { text: formatted, status, remaining };
    };

    const gwDeadline = formatDeadline(gw_deadline);
    const waiversDeadline = formatDeadline(waivers_deadline);

    this.deadlinesContainer.innerHTML = `
      <div class="deadlines-row">
        <div class="deadline-item">
          <span class="deadline-label">GW${next_gw} Deadline</span>
          <span class="deadline-time ${gwDeadline.status}">${gwDeadline.text}</span>
          <span class="deadline-remaining ${gwDeadline.status}">${gwDeadline.remaining}</span>
        </div>
        <div class="deadline-item">
          <span class="deadline-label">Waivers</span>
          <span class="deadline-time ${waiversDeadline.status}">${waiversDeadline.text}</span>
          <span class="deadline-remaining ${waiversDeadline.status}">${waiversDeadline.remaining}</span>
        </div>
      </div>
    `;
    this.deadlinesContainer.classList.remove("hidden");
  }

  renderMonthly() {
    if (!this.monthlyData || !this.monthlyData.length) {
      this.monthlyContainer.innerHTML =
        '<p class="empty-state">No monthly data available</p>';
      return;
    }

    // Reverse to show most recent month first
    const sortedMonths = [...this.monthlyData].reverse();

    this.monthlyContainer.innerHTML = sortedMonths
      .map((month) => {
        const winnerName = month.winner
          ? this.escapeHtml(month.winner.entry_name)
          : "-";

        const totalGws = month.total_gws || 0;
        const playedGws = month.played_gws || 0;
        const monthComplete = totalGws > 0 && playedGws >= totalGws;

        return `
                <div class="monthly-card">
                    <div class="monthly-header">
                        <h3>${month.month_name}</h3>
                        <div class="monthly-header-right">
                            <span class="gws-summary">${playedGws}/${totalGws} GWs</span>
                            ${
                              month.winner
                                ? `<span class="winner-badge">${winnerName}</span>`
                                : ""
                            }
                        </div>
                    </div>
                    <table class="monthly-table">
                        <thead>
                            <tr>
                                <th>Rank</th>
                                <th>Team</th>
                                <th>Manager</th>
                                <th>Points</th>
                                <th class="col-cash">Cash</th>
                            </tr>
                        </thead>
                        <tbody>
                            ${month.entries
                              .map((entry) => {
                                const rankClass =
                                  entry.rank <= 3
                                    ? `monthly-rank-${entry.rank}`
                                    : "";
                                const cash = monthComplete
                                  ? this.monthCash(month, entry)
                                  : null;

                                return `
                                    <tr>
                                        <td class="monthly-rank ${rankClass}">${
                                  entry.rank
                                }</td>
                                        <td>${this.escapeHtml(
                                          entry.entry_name
                                        )}</td>
                                        <td class="manager-name">${this.escapeHtml(
                                          entry.player_name
                                        )}</td>
                                        <td class="monthly-points">${
                                          entry.total_points
                                        }</td>
                                        <td class="cash-cell ${this.cashClass(
                                          cash
                                        )}">${
                                  cash === null ? "–" : this.formatCash(cash)
                                }</td>
                                    </tr>
                                `;
                              })
                              .join("")}
                        </tbody>
                    </table>
                </div>
            `;
      })
      .join("");
  }

  renderBenchStats() {
    if (!this.benchData || !this.benchData.entries) {
      this.benchStatsContainer.innerHTML =
        '<p class="empty-state">No bench data available</p>';
      return;
    }

    if (!this.benchData.current_gw) {
      this.benchStatsContainer.innerHTML =
        '<p class="empty-state">No bench points until GW1 has been played</p>';
      return;
    }

    const entries = this.benchData.entries;
    const currentGw = this.benchData.current_gw;

    this.benchStatsContainer.innerHTML = `
      <div class="bench-summary">
        <p class="bench-info">Data through GW ${currentGw}</p>
      </div>
      <div class="table-container">
        <table class="bench-table">
          <thead>
            <tr>
              <th class="col-rank">#</th>
              <th class="col-team">Team</th>
              <th class="col-manager">Manager</th>
              <th class="col-stat">Total</th>
              <th class="col-stat">Avg</th>
              <th class="col-stat col-worst">Worst</th>
            </tr>
          </thead>
          <tbody>
            ${entries.map((entry) => this.renderBenchRow(entry)).join("")}
          </tbody>
        </table>
      </div>
    `;

    // Add click handlers for expandable rows
    document.querySelectorAll(".bench-row").forEach((row) => {
      row.addEventListener("click", () => this.toggleBenchDetails(row));
    });
  }

  renderBenchRow(entry) {
    const rankClass = this.rankClass(entry.rank);
    const worstGwDisplay = entry.worst_gw
      ? `<span class="worst-pts">${entry.worst_gw_points}</span><span class="worst-gw-num">GW${entry.worst_gw}</span>`
      : "-";

    return `
      <tr class="bench-row ${rankClass}" data-entry-id="${entry.entry_id}">
        <td>
          <div class="rank-cell">
            <span class="rank-number">${entry.rank}</span>
          </div>
        </td>
        <td>
          <div class="team-name">${this.escapeHtml(entry.entry_name)}</div>
        </td>
        <td>
          <div class="manager-name">${this.escapeHtml(entry.player_name)}</div>
        </td>
        <td class="bench-total">${entry.total_bench_points}</td>
        <td class="bench-avg">${entry.avg_bench_points}</td>
        <td class="bench-worst">${worstGwDisplay}</td>
      </tr>
      <tr class="bench-details hidden" id="details-${entry.entry_id}">
        <td colspan="6">
          <div class="bench-gw-breakdown">
            <h4>Gameweek Breakdown</h4>
            <div class="gw-chips">
              ${entry.gameweeks
                .map(
                  (gw) => `
                <div class="gw-chip ${
                  gw.bench_points >= 10
                    ? "high-bench"
                    : gw.bench_points >= 5
                    ? "med-bench"
                    : ""
                }">
                  <span class="gw-num">GW${gw.gw}</span>
                  <span class="gw-pts">${gw.bench_points}</span>
                </div>
              `
                )
                .join("")}
            </div>
          </div>
        </td>
      </tr>
    `;
  }

  toggleBenchDetails(row) {
    const entryId = row.dataset.entryId;
    const detailsRow = document.getElementById(`details-${entryId}`);
    if (detailsRow) {
      detailsRow.classList.toggle("hidden");
      row.classList.toggle("expanded");
    }
  }

  getMovementIcon(movement) {
    switch (movement) {
      case "up":
        return "▲";
      case "down":
        return "▼";
      default:
        return "–";
    }
  }

  switchTab(tabName, updateUrl = true) {
    // Stop live polling when leaving live tab
    if (this.currentTab === "live" && tabName !== "live") {
      this.stopLivePolling();
    }

    this.currentTab = tabName;

    // Update tab buttons
    document.querySelectorAll(".tab").forEach((tab) => {
      tab.classList.toggle("active", tab.dataset.tab === tabName);
    });

    // Update tab content
    document.querySelectorAll(".tab-content").forEach((content) => {
      content.classList.toggle("active", content.id === `${tabName}-tab`);
    });

    // Update URL
    if (updateUrl) {
      this.updateUrl();
    }

    // Load games data when games tab is selected
    if (tabName === "games") {
      this.loadGamesData();
    }

    // Lazy load data for the active stats sub-tab
    if (tabName === "stats") {
      this.loadStatsSubTabData(this.currentStatsSubTab);
    }

    // Initialize live tab when selected
    if (tabName === "live" && this.leagueId) {
      this.initLiveTab();
    }
  }

  switchStandingsSubTab(subTabName, updateUrl = true) {
    this.currentStandingsSubTab = subTabName;

    // Update sub-tab buttons (only within standings)
    document.querySelectorAll(".standings-sub-tabs .sub-tab").forEach((tab) => {
      tab.classList.toggle("active", tab.dataset.subtab === subTabName);
    });

    // Update sub-tab content (only within standings)
    document
      .querySelectorAll("#standings-tab .subtab-content")
      .forEach((content) => {
        content.classList.toggle(
          "active",
          content.id === `${subTabName}-subtab`
        );
      });

    // Update URL
    if (updateUrl) {
      this.updateUrl();
    }

    if (subTabName === "race" && !this.raceDataLoaded && this.leagueId) {
      this.loadRaceData();
    }
  }

  switchStatsSubTab(subTabName, updateUrl = true) {
    this.currentStatsSubTab = subTabName;

    // Update sub-tab buttons (only within stats)
    document.querySelectorAll("#stats-tab .sub-tab").forEach((tab) => {
      tab.classList.toggle("active", tab.dataset.subtab === subTabName);
    });

    // Update sub-tab content (only within stats)
    document
      .querySelectorAll("#stats-tab .subtab-content")
      .forEach((content) => {
        content.classList.toggle(
          "active",
          content.id === `${subTabName}-subtab`
        );
      });

    // Update URL
    if (updateUrl) {
      this.updateUrl();
    }

    // Load data when switching to sub-tabs
    this.loadStatsSubTabData(subTabName);
  }

  async loadPlayerData() {
    // Check if we already have the data cached
    if (this.playerDataCache.all) {
      this.playerData = this.playerDataCache.all;
      this.playerDataNextGw.textContent = this.playerData.next_gw;
      this.renderPlayerData();
      this.updatePlayerDataTitle();
      return;
    }

    await this._fetchTabData({
      container: this.playerDataResults,
      loadingText: "Loading player data...",
      url: `/api/players/data${
        this.leagueId ? `?league_id=${this.leagueId}` : ""
      }`,
      errorLabel: "Failed to load player data",
      httpError: (response) => "API returned " + response.status,
      onData: (data) => {
        this.playerData = data;
        this.playerDataCache.all = data; // Cache the full dataset
        this.playerDataNextGw.textContent = data.next_gw;
        this.renderPlayerData();
        this.updatePlayerDataTitle();
      },
    });
  }

  switchPlayerDataFilter(filter) {
    if (this.playerDataFilter === filter) return;

    this.playerDataFilter = filter;

    document.querySelectorAll(".player-data-filter-tab").forEach((tab) => {
      tab.classList.toggle("active", tab.dataset.filter === filter);
    });

    if (filter === "available" && !this.leagueId) {
      this.playerDataResults.innerHTML = `
        <p class="empty-state">Please load a league first to see available players</p>
      `;
      return;
    }

    // Just re-render with the new filter (no API call needed!)
    this.renderPlayerData();
    this.updatePlayerDataTitle();
  }

  updatePlayerDataTitle() {
    const titleElement = document.getElementById("playerDataTitle");
    const subtitleElement = document.getElementById("playerDataSubtitle");

    if (!titleElement || !subtitleElement) return;

    // Build description based on active filters
    const parts = [];

    // Position filters
    const activePositions = this.getActivePositionFilters();
    if (activePositions.length > 0 && activePositions.length < 4) {
      parts.push(activePositions.join("/"));
    }

    // Sort criteria
    const sortLabels = {
      ep_next: "by Predicted Points",
      xA_per_90: "by xA/90",
      xG_per_90: "by xG/90",
      xGI_per_90: "by xGI/90",
      xGC_per_90: "by xGC/90",
      def_per_90: "by Def/90",
      minutes: "by Minutes",
    };

    const sortLabel = sortLabels[this.playerSortBy] || "";
    if (sortLabel) {
      parts.push(sortLabel);
    }

    // Update title
    titleElement.textContent = parts.join(" ");

    // Update subtitle based on sort criteria
    if (this.playerSortBy === "ep_next") {
      subtitleElement.textContent = "for next GW";
    } else {
      subtitleElement.textContent = "";
    }
  }

  showFiltersModal() {
    // Initialize temp state with current applied filters
    this.tempPlayerSortBy = this.playerSortBy;
    this.tempPlayerPositionFilters = this.getActivePositionFilters();

    // Set the UI to match temp state
    const sortSelect = document.getElementById("sortBySelect");
    if (sortSelect) {
      sortSelect.value = this.tempPlayerSortBy;
    }

    // Set checkboxes
    document
      .querySelectorAll(".position-filter-checkbox")
      .forEach((checkbox) => {
        checkbox.checked = this.tempPlayerPositionFilters.includes(
          checkbox.value
        );
      });

    const modal = document.getElementById("filtersModal");
    if (modal) {
      modal.style.display = "flex";
    }
  }

  closeFiltersModal() {
    const modal = document.getElementById("filtersModal");
    if (modal) {
      modal.style.display = "none";
    }
  }

  applyFilters() {
    // Apply the temporary filters to actual state
    this.playerSortBy = this.tempPlayerSortBy;

    // Re-render with new filters
    this.renderPlayerData();
    this.updatePlayerDataTitle();

    // Close modal
    this.closeFiltersModal();
  }

  async loadTeamPredictionsData() {
    if (this.predictionsDataLoaded || !this.leagueId) return;

    await this._fetchTabData({
      container: this.predictionsContainer,
      loadingText: "Loading team predictions...",
      url: `/api/league/${this.leagueId}/predictions`,
      errorLabel: "Failed to load predictions",
      onData: (data) => {
        this.predictionsData = data;
        this.predictionsDataLoaded = true;
        this.renderPredictions();
      },
    });
  }

  renderPlayerData() {
    if (!this.playerData || !this.playerData.players) {
      this.playerDataResults.innerHTML =
        '<p class="empty-state">No player data available</p>';
      return;
    }

    let players = [...this.playerData.players];
    const ownedIds = new Set(this.playerData.owned_player_ids || []);

    // Filter by availability
    if (this.playerDataFilter === "available") {
      if (!this.leagueId) {
        this.playerDataResults.innerHTML = `
          <p class="empty-state">Please load a league first to see available players</p>
        `;
        return;
      }
      players = players.filter((p) => !ownedIds.has(p.id));
    }

    // Filter by position (if any position filters are active)
    const activePositions = this.getActivePositionFilters();
    if (activePositions.length > 0 && activePositions.length < 4) {
      players = players.filter((p) => activePositions.includes(p.position));
    }

    // Filter by minutes threshold for per-90 stats
    const sortBy = this.playerSortBy || "ep_next";
    const isPer90Stat = [
      "xA_per_90",
      "xG_per_90",
      "xGI_per_90",
      "xGC_per_90",
      "def_per_90",
    ].includes(sortBy);
    if (isPer90Stat) {
      // Only show players with at least 60% of possible minutes played
      const currentGw = this.playerData.current_gw || 20;
      const possibleMinutes = currentGw * 90;
      const minMinutes = possibleMinutes * 0.6; // player needs to have played at least 60% of possible minutes, to be eligible
      players = players.filter((p) => p.minutes >= minMinutes);
    }

    // Filter by search query
    const query = this.playerSearch.value.toLowerCase().trim();
    if (query) {
      players = players.filter(
        (p) =>
          p.name.toLowerCase().includes(query) ||
          (p.full_name || "").toLowerCase().includes(query) ||
          p.team.toLowerCase().includes(query)
      );
    }

    // Sort by selected metric
    players = this.sortPlayers(players, sortBy);

    // Show up to 20 results
    players = players.slice(0, 20);

    if (players.length === 0) {
      this.playerDataResults.innerHTML = `
        <p class="no-results">No players found</p>
      `;
      return;
    }

    this.playerDataResults.innerHTML = `
      <div class="player-ep-list">
        ${players
          .map((p, idx) =>
            this.renderPlayerDataRow(p, query ? null : idx + 1, sortBy)
          )
          .join("")}
      </div>
    `;
  }

  getActivePositionFilters() {
    const checkboxes = document.querySelectorAll(
      ".position-filter-checkbox:checked"
    );
    return Array.from(checkboxes).map((cb) => cb.value);
  }

  sortPlayers(players, sortBy) {
    const sorted = [...players];

    switch (sortBy) {
      case "ep_next":
        return sorted.sort((a, b) => b.ep_next - a.ep_next);
      case "xA_per_90":
        return sorted.sort((a, b) => {
          const aVal = a.expected_assists_per_90 || 0;
          const bVal = b.expected_assists_per_90 || 0;
          return bVal - aVal;
        });
      case "xG_per_90":
        return sorted.sort((a, b) => {
          const aVal = a.expected_goals_per_90 || 0;
          const bVal = b.expected_goals_per_90 || 0;
          return bVal - aVal;
        });
      case "xGI_per_90":
        return sorted.sort((a, b) => {
          const aVal = a.expected_goal_involvements_per_90 || 0;
          const bVal = b.expected_goal_involvements_per_90 || 0;
          return bVal - aVal;
        });
      case "xGC_per_90":
        return sorted.sort((a, b) => {
          const aVal = a.expected_goals_conceded_per_90 || 0;
          const bVal = b.expected_goals_conceded_per_90 || 0;
          return aVal - bVal; // Lower is better for conceded
        });
      case "def_per_90":
        return sorted.sort((a, b) => {
          const aVal = a.defensive_contributions_per_90 || 0;
          const bVal = b.defensive_contributions_per_90 || 0;
          return bVal - aVal;
        });
      case "minutes":
        return sorted.sort((a, b) => b.minutes - a.minutes);
      default:
        return sorted;
    }
  }

  renderPlayerDataRow(player, rank = null, sortBy = "ep_next") {
    const posClass = `pos-${player.position.toLowerCase()}`;
    const injuryIcon =
      player.chance_of_playing !== null && player.chance_of_playing < 100
        ? `<span class="injury-flag" title="${
            player.news || "Doubt"
          }">⚠️</span>`
        : "";

    // Calculate the display value based on sort criteria
    let displayValue;
    switch (sortBy) {
      case "xA_per_90":
        displayValue = (player.expected_assists_per_90 || 0).toFixed(2);
        break;
      case "xG_per_90":
        displayValue = (player.expected_goals_per_90 || 0).toFixed(2);
        break;
      case "xGI_per_90":
        displayValue = (player.expected_goal_involvements_per_90 || 0).toFixed(
          2
        );
        break;
      case "xGC_per_90":
        displayValue = (player.expected_goals_conceded_per_90 || 0).toFixed(2);
        break;
      case "def_per_90":
        displayValue = (player.defensive_contributions_per_90 || 0).toFixed(2);
        break;
      case "minutes":
        displayValue = player.minutes;
        break;
      case "ep_next":
      default:
        displayValue = player.ep_next;
        break;
    }

    // Highlight based on rank (top 2 get highlight)
    const epClass = rank && rank <= 2 ? "ep-high" : "";

    // Show owner chip in "All Players" view
    const owner =
      this.playerDataFilter === "all"
        ? this.playerData?.owned_by?.[player.id]
        : null;
    const ownedChip = owner
      ? `<span class="owned-chip">Owned by ${this.escapeHtml(
          owner.manager
        )}</span>`
      : "";

    return `
      <div class="player-ep-row ${epClass}">
        ${rank ? `<span class="ep-rank">${rank}</span>` : ""}
        <div class="ep-player-info">
          <span class="ep-player-name">${this.escapeHtml(
            player.name
          )} ${injuryIcon}</span>
          <span class="ep-player-meta">
            <span class="ep-pos ${posClass}">${player.position}</span>
            <span class="ep-team">${player.team}</span>
            ${ownedChip}
          </span>
        </div>
        <span class="ep-points">${displayValue}</span>
      </div>
    `;
  }

  handlePlayerSearch() {
    if (!this.playerData) return;
    this.renderPlayerData();
  }

  renderPredictions() {
    if (!this.predictionsData || !this.predictionsData.entries) {
      this.predictionsContainer.innerHTML =
        '<p class="empty-state">No predictions data available</p>';
      return;
    }

    const entries = this.predictionsData.entries;
    const nextGw = this.predictionsData.next_gw;

    this.predictionsContainer.innerHTML = `
      <div class="predictions-summary">
        <p class="predictions-info">Predicted points for GW ${nextGw} (based on GW ${
      this.predictionsData.current_gw
    } lineup)</p>
      </div>
      <div class="table-container">
        <table class="predictions-table">
          <thead>
            <tr>
              <th class="col-rank">#</th>
              <th class="col-team">Team</th>
              <th class="col-manager">Manager</th>
              <th class="col-predicted">Predicted</th>
              <th class="col-bench-ep">Bench</th>
              <th class="col-flags">Flags</th>
            </tr>
          </thead>
          <tbody>
            ${entries.map((entry) => this.renderPredictionRow(entry)).join("")}
          </tbody>
        </table>
      </div>
    `;

    // Add click handlers for expandable rows
    document.querySelectorAll(".prediction-row").forEach((row) => {
      row.addEventListener("click", () => this.togglePredictionDetails(row));
    });
  }

  renderPredictionRow(entry) {
    const rankClass = this.rankClass(entry.rank);
    const flagCount = entry.flagged_bench ? entry.flagged_bench.length : 0;
    const flagDisplay =
      flagCount > 0
        ? `<span class="flag-badge">${flagCount} 🔥</span>`
        : '<span class="no-flags">-</span>';

    return `
      <tr class="prediction-row ${rankClass}" data-entry-id="${entry.entry_id}">
        <td>
          <div class="rank-cell">
            <span class="rank-number">${entry.rank}</span>
          </div>
        </td>
        <td>
          <div class="team-name">${this.escapeHtml(entry.entry_name)}</div>
        </td>
        <td>
          <div class="manager-name">${this.escapeHtml(entry.player_name)}</div>
        </td>
        <td class="predicted-pts">${entry.predicted_points}</td>
        <td class="bench-ep">${entry.bench_points}</td>
        <td class="flags-cell">${flagDisplay}</td>
      </tr>
      <tr class="prediction-details hidden" id="pred-details-${entry.entry_id}">
        <td colspan="6">
          <div class="squad-breakdown">
            <div class="squad-section">
              <h4>Starting XI</h4>
              <div class="player-chips">
                ${entry.starting_xi
                  .map((p) => this.renderPlayerChip(p))
                  .join("")}
              </div>
            </div>
            ${
              entry.flagged_bench && entry.flagged_bench.length > 0
                ? `
              <div class="squad-section bench-section">
                <h4>🔥 High EP on Bench</h4>
                <div class="player-chips">
                  ${entry.flagged_bench
                    .map((p) => this.renderPlayerChip(p, true))
                    .join("")}
                </div>
              </div>
            `
                : ""
            }
            <div class="squad-section bench-section">
              <h4>Bench</h4>
              <div class="player-chips">
                ${entry.bench.map((p) => this.renderPlayerChip(p)).join("")}
              </div>
            </div>
          </div>
        </td>
      </tr>
    `;
  }

  renderPlayerChip(player, highlighted = false) {
    const posClass = `pos-${player.position.toLowerCase()}`;
    const epClass =
      player.ep_next >= 6 ? "ep-high" : player.ep_next >= 4 ? "ep-med" : "";
    const highlightClass = highlighted ? "chip-highlighted" : "";
    const injuryIcon =
      player.chance_of_playing !== null && player.chance_of_playing < 100
        ? `<span class="injury-flag" title="${
            player.news || "Doubt"
          }">⚠️</span>`
        : "";

    return `
      <div class="player-chip ${posClass} ${epClass} ${highlightClass}">
        <span class="chip-name">${player.name}</span>
        <span class="chip-team">${player.team}</span>
        <span class="chip-ep">${player.ep_next}</span>
        ${injuryIcon}
      </div>
    `;
  }

  togglePredictionDetails(row) {
    const entryId = row.dataset.entryId;
    const detailsRow = document.getElementById(`pred-details-${entryId}`);
    if (detailsRow) {
      detailsRow.classList.toggle("hidden");
      row.classList.toggle("expanded");
    }
  }

  async loadInFormData() {
    if (this.inFormDataLoaded) return;

    await this._fetchTabData({
      container: this.inFormContainer,
      loadingText: "Loading in-form players...",
      url: "/api/players/in-form?gws=5&top=10",
      errorLabel: "Failed to load in-form players",
      onData: (data) => {
        this.inFormData = data;
        this.inFormDataLoaded = true;
        this.renderInFormPlayers();
      },
    });
  }

  renderInFormPlayers() {
    if (!this.inFormData || !this.inFormData.players) {
      this.inFormContainer.innerHTML =
        '<p class="empty-state">No in-form data available</p>';
      return;
    }

    const players = this.inFormData.players;
    const gwRange = this.inFormData.gw_range || [];

    this.inFormContainer.innerHTML = `
      <div class="inform-summary">
        <p class="inform-info">Based on GW ${gwRange[0]} - GW ${
      gwRange[gwRange.length - 1]
    }</p>
      </div>
      <div class="table-container">
        <table class="inform-table">
          <thead>
            <tr>
              <th class="col-rank">#</th>
              <th class="col-player">Player</th>
              <th class="col-team">Team</th>
              ${gwRange
                .map((gw) => `<th class="col-gw-pts">GW${gw}</th>`)
                .join("")}
              <th class="col-total">Total</th>
            </tr>
          </thead>
          <tbody>
            ${players
              .map((player) => this.renderInFormRow(player, gwRange))
              .join("")}
          </tbody>
        </table>
      </div>
    `;
  }

  renderInFormRow(player, gwRange) {
    const rankClass = this.rankClass(player.rank);
    const posClass = `pos-${player.position.toLowerCase()}`;

    const gwCells = gwRange
      .map((gw) => {
        const gwData = player.gameweeks.find((g) => g.gw === gw);
        const pts = gwData ? gwData.points : 0;
        const ptsClass =
          pts >= 10
            ? "pts-high"
            : pts >= 5
            ? "pts-med"
            : pts <= 1
            ? "pts-low"
            : "";
        return `<td class="gw-pts ${ptsClass}">${pts}</td>`;
      })
      .join("");

    return `
      <tr class="${rankClass}">
        <td>
          <div class="rank-cell">
            <span class="rank-number">${player.rank}</span>
          </div>
        </td>
        <td>
          <div class="player-info">
            <span class="player-name">${this.escapeHtml(player.name)}</span>
            <span class="player-pos ${posClass}">${player.position}</span>
          </div>
        </td>
        <td class="player-team">${this.escapeHtml(player.team)}</td>
        ${gwCells}
        <td class="inform-total">${player.total_points}</td>
      </tr>
    `;
  }

  async loadFixturesData() {
    if (this.fixturesDataLoaded) return;

    await this._fetchTabData({
      container: this.fixturesContainer,
      loadingText: "Loading fixtures...",
      url: "/api/fixtures/difficulty?gws=3",
      errorLabel: "Failed to load fixtures",
      httpError: (response) => "API returned " + response.status,
      onData: (data) => {
        this.fixturesData = data;
        this.fixturesDataLoaded = true;
        this.renderFixtures();
      },
    });
  }

  renderFixtures() {
    if (!this.fixturesData || !this.fixturesData.teams) {
      this.fixturesContainer.innerHTML =
        '<p class="empty-state">No fixtures data available</p>';
      return;
    }

    const teams = this.fixturesData.teams;
    const upcomingGws = this.fixturesData.upcoming_gws || [];

    this.fixturesContainer.innerHTML = `
      <div class="fixtures-summary">
        <p class="fixtures-info">Showing GW ${upcomingGws[0]} - GW ${
      upcomingGws[upcomingGws.length - 1]
    }</p>
      </div>
      <div class="table-container">
        <table class="fixtures-table">
          <thead>
            <tr>
              <th class="col-rank">#</th>
              <th class="col-team">Team</th>
              ${upcomingGws
                .map((gw) => `<th class="col-fixture">GW${gw}</th>`)
                .join("")}
              <th class="col-avg">Avg</th>
            </tr>
          </thead>
          <tbody>
            ${teams
              .map((team) => this.renderFixtureRow(team, upcomingGws))
              .join("")}
          </tbody>
        </table>
      </div>
    `;
  }

  renderFixtureRow(team, upcomingGws) {
    const rankClass =
      team.rank <= 5 ? "easy-fixtures" : team.rank >= 16 ? "hard-fixtures" : "";

    const fixtureCells = upcomingGws
      .map((gw) => {
        const fixture = team.fixtures.find((f) => f.gw === gw);
        if (!fixture) {
          return `<td class="fixture-cell">-</td>`;
        }

        const diffClass = this.getDifficultyClass(fixture.difficulty);
        const homeAway = fixture.is_home ? "(H)" : "(A)";

        return `<td class="fixture-cell ${diffClass}">${fixture.opponent} ${homeAway}</td>`;
      })
      .join("");

    const avgClass = this.getDifficultyClass(Math.round(team.avg_difficulty));

    return `
      <tr class="${rankClass}">
        <td>
          <div class="rank-cell">
            <span class="rank-number">${team.rank}</span>
          </div>
        </td>
        <td class="team-cell">${this.escapeHtml(team.team_name)}</td>
        ${fixtureCells}
        <td class="avg-cell ${avgClass}">${team.avg_difficulty}</td>
      </tr>
    `;
  }

  getDifficultyClass(difficulty) {
    if (difficulty <= 2) return "fdr-easy";
    if (difficulty === 3) return "fdr-medium";
    if (difficulty === 4) return "fdr-hard";
    return "fdr-very-hard";
  }

  // ================== LIVE TAB METHODS ==================

  initLiveTab() {
    const container = document.getElementById("liveContainer");

    // If we have standings data, show team selector
    if (this.standingsData && this.standingsData.length > 0) {
      // Load default team from localStorage if no team selected
      if (!this.liveEntryId) {
        const defaultTeam = localStorage.getItem("fpl_default_team");
        if (defaultTeam) {
          const teamExists = this.standingsData.some(
            (e) => e.entry_id.toString() === defaultTeam
          );
          if (teamExists) {
            this.liveEntryId = parseInt(defaultTeam);
          }
        }
      }

      this.renderLiveTeamSelector();

      // Load data if team is selected
      if (this.liveEntryId) {
        this.loadLiveData();
        this.syncPushTeam();
      }
    } else {
      container.innerHTML =
        '<p class="empty-state">Load a league first to view live updates</p>';
    }

    this.updateNotifyButton();
  }

  setupLiveInfoTooltip() {
    const btn = document.getElementById("liveInfoBtn");
    const tooltip = document.getElementById("liveInfoTooltip");
    if (!btn || !tooltip) return;

    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      const isShowing = tooltip.classList.toggle("show");

      // Only dynamically position on mobile (fixed positioning)
      if (isShowing && window.innerWidth <= 768) {
        const rect = btn.getBoundingClientRect();
        tooltip.style.top = rect.bottom + 8 + "px";
      } else {
        tooltip.style.top = "";
      }
    });

    // Close tooltip when clicking outside
    document.addEventListener("click", (e) => {
      if (!btn.contains(e.target) && !tooltip.contains(e.target)) {
        tooltip.classList.remove("show");
      }
    });
  }

  renderLiveTeamSelector() {
    const container = document.getElementById("liveContainer");
    const defaultTeam = localStorage.getItem("fpl_default_team");
    const isDefault =
      this.liveEntryId && this.liveEntryId.toString() === defaultTeam;

    const selectorHtml = `
      <div class="live-team-selector">
        <select class="team-select" id="liveTeamSelect">
          <option value="" disabled ${
            !this.liveEntryId ? "selected" : ""
          }>Select a team...</option>
          ${this.standingsData
            .map(
              (entry) => `
            <option value="${entry.entry_id}" ${
                entry.entry_id === this.liveEntryId ? "selected" : ""
              }>
              ${this.escapeHtml(entry.entry_name)} (${this.escapeHtml(
                entry.player_name
              )})
            </option>
          `
            )
            .join("")}
        </select>
        <button class="default-team-btn ${
          isDefault ? "is-default" : ""
        }" id="setDefaultTeam" title="${
      isDefault ? "Remove as default" : "Set as default team"
    }">
          <span class="star-icon">${isDefault ? "★" : "☆"}</span>
        </button>
      </div>
      <div id="livePitchContainer">
        ${
          this.liveEntryId
            ? `
          <div class="loading-stats">
            <div class="spinner-small"></div>
            <p>Loading live data...</p>
          </div>
        `
            : `
          <p class="empty-state">Select a team to view live points</p>
        `
        }
      </div>
    `;

    container.innerHTML = selectorHtml;

    // Add change listener
    document
      .getElementById("liveTeamSelect")
      .addEventListener("change", (e) => {
        const value = e.target.value;
        if (value) {
          this.liveEntryId = parseInt(value);
          this.lastLivePoints = {};
          this.loadLiveData();
          this.updateDefaultButton();
          this.syncPushTeam();
        }
      });

    // Add default team button listener
    document.getElementById("setDefaultTeam").addEventListener("click", () => {
      if (!this.liveEntryId) return;

      const currentDefault = localStorage.getItem("fpl_default_team");
      if (currentDefault === this.liveEntryId.toString()) {
        localStorage.removeItem("fpl_default_team");
      } else {
        localStorage.setItem("fpl_default_team", this.liveEntryId.toString());
      }
      this.updateDefaultButton();
    });
  }

  updateDefaultButton() {
    const btn = document.getElementById("setDefaultTeam");
    if (!btn) return;

    const defaultTeam = localStorage.getItem("fpl_default_team");
    const isDefault =
      this.liveEntryId && this.liveEntryId.toString() === defaultTeam;

    btn.classList.toggle("is-default", isDefault);
    btn.title = isDefault ? "Remove as default" : "Set as default team";
    btn.querySelector(".star-icon").textContent = isDefault ? "★" : "☆";
  }

  // ================== PUSH NOTIFICATIONS ==================
  // Live-event notifications for the team selected in the dropdown. The bell
  // subscribes this browser and binds it to the current entry; changing the
  // dropdown re-binds it, so notifications always follow the visible team.

  isPushSupported() {
    return (
      !!this.vapidPublicKey &&
      !!this.pushBackendEnabled &&
      "serviceWorker" in navigator &&
      "PushManager" in window &&
      "Notification" in window
    );
  }

  urlBase64ToUint8Array(base64String) {
    const padding = "=".repeat((4 - (base64String.length % 4)) % 4);
    const base64 = (base64String + padding)
      .replace(/-/g, "+")
      .replace(/_/g, "/");
    const raw = atob(base64);
    return Uint8Array.from([...raw].map((c) => c.charCodeAt(0)));
  }

  // Prefer the root-scope registration (during the /static/ -> / migration
  // both can exist for a moment); fall back to whatever is active.
  async swRegistration() {
    if (!("serviceWorker" in navigator)) return null;
    const regs = await navigator.serviceWorker.getRegistrations();
    return (
      regs.find((r) => new URL(r.scope).pathname === "/") ||
      regs.find((r) => r.active) ||
      regs[0] ||
      null
    );
  }

  // Push pretplata zivi na SW registraciji - kad se registracija promeni
  // (migracija scope-a, reinstalacija PWA), stara pretplata nestane iako je
  // zvonce "on". Tiho je obnovi (dozvola vec postoji, nema prompta).
  async ensurePushSubscription() {
    if (localStorage.getItem("fpl_live_notify") !== "on") return;
    if (!this.isPushSupported() || Notification.permission !== "granted")
      return;
    try {
      const reg = await this.swRegistration();
      if (!reg) return;
      let sub = await reg.pushManager.getSubscription();
      if (!sub) {
        sub = await reg.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: this.urlBase64ToUint8Array(this.vapidPublicKey),
        });
      }
      const entry =
        this.liveEntryId ||
        parseInt(localStorage.getItem("fpl_default_team"), 10);
      if (!entry) return;
      await fetch("/api/push/subscribe", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ subscription: sub, entry_id: entry }),
      });
    } catch (e) {
      console.error("ensurePushSubscription failed:", e);
    }
  }

  setupNotifyButton() {
    const btn = document.getElementById("liveNotifyBtn");
    if (!btn) return;
    btn.addEventListener("click", () => this.onNotifyButtonClick());
    this.updateNotifyButton();
  }

  updateNotifyButton() {
    const btn = document.getElementById("liveNotifyBtn");
    if (!btn) return;

    if (!this.isPushSupported()) {
      btn.hidden = true;
      return;
    }
    btn.hidden = false;

    const perm = Notification.permission;
    const wantOn = localStorage.getItem("fpl_live_notify") === "on";
    const icon = btn.querySelector(".notify-icon");

    btn.classList.remove("is-on", "is-denied");
    if (perm === "denied") {
      btn.classList.add("is-denied");
      btn.title = "Notifications blocked - enable them in browser settings";
      if (icon) icon.textContent = "🔕";
    } else if (perm === "granted" && wantOn) {
      btn.classList.add("is-on");
      btn.title = "Notifications on - tap to mute";
      if (icon) icon.textContent = "🔔";
    } else {
      btn.title = "Enable notifications for this team";
      if (icon) icon.textContent = "🔕";
    }
  }

  async onNotifyButtonClick() {
    if (!this.isPushSupported()) return;
    if (Notification.permission === "denied") {
      this.showError(
        "Notifications are blocked. Enable them in your browser settings."
      );
      return;
    }
    if (localStorage.getItem("fpl_live_notify") === "on") {
      await this.disablePush();
    } else {
      await this.enablePush();
    }
  }

  async enablePush() {
    if (!this.liveEntryId) {
      this.showError("Select a team first to enable notifications.");
      return;
    }
    try {
      const perm = await Notification.requestPermission();
      if (perm !== "granted") {
        this.updateNotifyButton();
        return;
      }
      const reg = await this.swRegistration();
      if (!reg) throw new Error("no active service worker registration");
      let sub = await reg.pushManager.getSubscription();
      if (!sub) {
        sub = await reg.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: this.urlBase64ToUint8Array(this.vapidPublicKey),
        });
      }
      const res = await fetch("/api/push/subscribe", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ subscription: sub, entry_id: this.liveEntryId }),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      localStorage.setItem("fpl_live_notify", "on");
      this.updateNotifyButton();
    } catch (e) {
      console.error("enablePush failed:", e);
      this.showError("Could not enable notifications. Try again.");
      this.updateNotifyButton();
    }
  }

  async disablePush() {
    try {
      const reg = await this.swRegistration();
      const sub = reg ? await reg.pushManager.getSubscription() : null;
      if (sub) {
        await fetch("/api/push/subscribe", {
          method: "DELETE",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ endpoint: sub.endpoint }),
        });
      }
    } catch (e) {
      console.error("disablePush failed:", e);
    } finally {
      localStorage.setItem("fpl_live_notify", "off");
      this.updateNotifyButton();
    }
  }

  // Re-bind the existing subscription to the currently selected team so
  // notifications follow the dropdown. No-op unless notifications are on.
  async syncPushTeam() {
    if (localStorage.getItem("fpl_live_notify") !== "on") return;
    if (!this.isPushSupported() || !this.liveEntryId) return;
    if (Notification.permission !== "granted") return;
    try {
      const reg = await this.swRegistration();
      const sub = reg ? await reg.pushManager.getSubscription() : null;
      if (!sub) return;
      await fetch("/api/push/subscribe", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ subscription: sub, entry_id: this.liveEntryId }),
      });
    } catch (e) {
      console.error("syncPushTeam failed:", e);
    }
  }

  async loadLiveData() {
    if (!this.leagueId || !this.liveEntryId) return;

    this.stopLivePolling();
    this.showLiveSpinner();
    try {
      const response = await fetch(
        `/api/league/${this.leagueId}/live/${this.liveEntryId}`
      );
      if (!response.ok) throw new Error("Failed to load live data");

      const data = await response.json();
      this.liveData = data;
      this.renderPitch();
      this.updateLiveStatus(true);
      this.scheduleLivePolling();
    } catch (error) {
      console.error("Error loading live data:", error);
      document.getElementById("livePitchContainer").innerHTML = `
        <p class="empty-state error-state">Failed to load live data: ${error.message}</p>
      `;
      this.updateLiveStatus(false);
    } finally {
      this.hideLiveSpinner();
    }
  }

  // Decides when the next refresh happens based on the gameweek's fixtures:
  // live game -> 30s; kickoff within 45min -> 2min; kickoff later -> one-shot
  // wake-up at kickoff-45min; everything finished or no fixtures -> no polling.
  scheduleLivePolling() {
    this.stopLivePolling();

    const status = this.liveData?.live_status;
    if (!status || !status.has_fixtures_scheduled) return;
    if (status.all_finished) return;

    const entryAtSchedule = this.liveEntryId;
    const refresh = () => {
      if (this.liveEntryId !== entryAtSchedule) {
        this.stopLivePolling();
        return;
      }
      this.refreshLiveData();
    };

    if (status.live) {
      this.livePollTimer = setInterval(refresh, 30000);
      this.livePollIsInterval = true;
      return;
    }

    if (status.next_kickoff) {
      const msToKickoff = new Date(status.next_kickoff).getTime() - Date.now();
      if (msToKickoff <= 45 * 60 * 1000) {
        this.livePollTimer = setInterval(refresh, 120000);
        this.livePollIsInterval = true;
      } else {
        this.livePollTimer = setTimeout(refresh, msToKickoff - 45 * 60 * 1000);
        this.livePollIsInterval = false;
      }
    }
  }

  scheduleLiveRetry() {
    // Connection problem - retry slowly until it recovers
    this.stopLivePolling();
    const entryAtSchedule = this.liveEntryId;
    this.livePollTimer = setTimeout(() => {
      if (this.liveEntryId === entryAtSchedule) this.refreshLiveData();
    }, 120000);
    this.livePollIsInterval = false;
  }

  stopLivePolling() {
    if (this.livePollTimer) {
      if (this.livePollIsInterval) {
        clearInterval(this.livePollTimer);
      } else {
        clearTimeout(this.livePollTimer);
      }
      this.livePollTimer = null;
      this.livePollIsInterval = false;
    }
  }

  showLiveSpinner() {
    const spinner = document.getElementById("pitchSpinner");
    if (spinner) spinner.classList.remove("hidden");
  }

  hideLiveSpinner() {
    const spinner = document.getElementById("pitchSpinner");
    if (spinner) spinner.classList.add("hidden");
  }

  async refreshLiveData() {
    if (!this.leagueId || !this.liveEntryId) return;

    // Newest request wins: a response that outlives a newer request (slow
    // network, overlapping 30s ticks, team switch) must not apply
    const seq = (this._liveRefreshSeq = (this._liveRefreshSeq ?? 0) + 1);
    this.showLiveSpinner();
    try {
      const response = await fetch(
        `/api/league/${this.leagueId}/live/${this.liveEntryId}`
      );
      if (!response.ok) throw new Error(`HTTP ${response.status}`);

      const data = await response.json();
      if (seq !== this._liveRefreshSeq) return;

      // Check for point changes
      const changes = this.detectPointChanges(data);

      this.liveData = data;
      this.renderPitch(changes);
      this.updateLiveStatus(true);
      this.scheduleLivePolling();
    } catch (error) {
      if (seq !== this._liveRefreshSeq) return;
      // Keep the stale pitch visible, but be honest about the connection
      console.error("Error refreshing live data:", error);
      this.updateLiveStatus(false);
      this.scheduleLiveRetry();
    } finally {
      if (seq === this._liveRefreshSeq) {
        this.hideLiveSpinner();
      }
    }
  }

  detectPointChanges(newData) {
    const changes = {};

    // Compare bonus-free display_points so provisional-BPS drift doesn't
    // flash cards on every poll
    for (const player of [
      ...(newData.starting_xi || []),
      ...(newData.bench || []),
    ]) {
      const oldPoints = this.lastLivePoints[player.id];
      if (oldPoints !== undefined && oldPoints !== player.display_points) {
        changes[player.id] = player.display_points - oldPoints;
      }
      this.lastLivePoints[player.id] = player.display_points;
    }

    return changes;
  }

  updateLiveStatus(connected) {
    const indicator = document.getElementById("liveIndicator");
    const status = document.getElementById("liveStatus");
    const updated = document.getElementById("lastUpdated");
    const updatedContainer = document.getElementById("liveUpdatedContainer");

    if (indicator) {
      indicator.classList.toggle("connected", connected);
      indicator.classList.toggle("active", connected);
    }

    if (status) {
      status.textContent = connected ? "Live" : "Disconnected";
    }

    if (updated && this.liveData) {
      const time = new Date(this.liveData.timestamp);
      updated.textContent = time.toLocaleTimeString();
    }

    // Show/hide last updated based on whether we have data
    if (updatedContainer) {
      updatedContainer.classList.toggle("hidden", !this.liveData);
    }
  }

  renderPitch(changes = {}) {
    if (!this.liveData) return;

    const container = document.getElementById("livePitchContainer");
    const data = this.liveData;

    if (data.lineup_available === false) {
      container.innerHTML =
        '<p class="empty-state">Lineup not available yet</p>';
      return;
    }

    // Group players by position for formation
    const startingXi = data.starting_xi || [];
    const gk = startingXi.filter((p) => p.position === "GK");
    const def = startingXi.filter((p) => p.position === "DEF");
    const mid = startingXi.filter((p) => p.position === "MID");
    const fwd = startingXi.filter((p) => p.position === "FWD");

    container.innerHTML = `
      <div class="pitch-container">
        <div class="pitch">
          <div class="pitch-spinner hidden" id="pitchSpinner"></div>
          <div class="pitch-score-badge">
            <span class="pitch-points">${data.total_points}</span>
            <span class="pitch-formation">${data.formation}</span>
          </div>
          <div class="pitch-row gk">
            ${gk.map((p) => this.renderPlayerCard(p, changes[p.id])).join("")}
          </div>
          <div class="pitch-row def">
            ${def.map((p) => this.renderPlayerCard(p, changes[p.id])).join("")}
          </div>
          <div class="pitch-row mid">
            ${mid.map((p) => this.renderPlayerCard(p, changes[p.id])).join("")}
          </div>
          <div class="pitch-row fwd">
            ${fwd.map((p) => this.renderPlayerCard(p, changes[p.id])).join("")}
          </div>
        </div>
        
        <div class="bench-section">
          <div class="bench-title">Bench (${data.bench_points} pts)</div>
          <div class="bench-players">
            ${data.bench
              .map((p) => this.renderPlayerCard(p, changes[p.id]))
              .join("")}
          </div>
        </div>
      </div>
    `;

    // Add click handlers to player cards
    container.querySelectorAll(".player-card").forEach((card) => {
      card.addEventListener("click", () => {
        const playerId = parseInt(card.dataset.playerId);
        if (playerId) this.openPlayerModal(playerId);
      });
    });
  }

  renderPlayerCard(player, pointChange) {
    const changeClass = pointChange ? "points-changed" : "";
    const provisionalClass = player.bonus_provisional ? "provisional" : "";

    // Determine if we should show points or fixture
    const gameStarted = player.fixture_started || player.has_played;
    const showFixture = !gameStarted && player.opponent;

    // Points display logic
    // Gray if: game finished, OR 0% chance of playing, OR didn't play
    const isUnavailable = player.chance_of_playing === 0;
    const didntPlay = player.fixture_finished && player.minutes === 0;
    const pointsClass =
      player.fixture_finished || isUnavailable || didntPlay
        ? "finished"
        : gameStarted
        ? "has-points"
        : "";
    const fixtureClass = showFixture ? "fixture-display" : "";

    // Fixture string like "EVE (A)", or "MCI (H), LIV (A)" in a double GW
    const fixtureText = player.opponent_label ?? "-";

    // Build event icons (only show if game has started)
    let events = "";
    if (gameStarted) {
      if (player.goals > 0) events += "⚽".repeat(player.goals);
      if (player.assists > 0) events += "🅰️".repeat(player.assists);
      if (player.clean_sheet > 0 && ["GK", "DEF"].includes(player.position))
        events += "🛡️";
      if (player.yellow_cards > 0) events += "🟨";
      if (player.red_cards > 0) events += "🟥";
      if (player.penalties_saved > 0) events += "🧤";
      if (player.own_goals > 0) events += "😬";
    }

    // Bonus badge (separate element on right edge)
    const bonusBadge =
      player.bonus > 0 && !showFixture
        ? `<div class="bonus-badge ${provisionalClass}">+${player.bonus}</div>`
        : "";

    // Get jersey image path
    const jerseyPath = this.getJerseyPath(player.team, player.position);
    const jerseyHtml = jerseyPath
      ? `<img src="${jerseyPath}" alt="${
          player.team
        }" class="jersey-img" onerror="this.style.display='none';this.nextElementSibling.style.display='block';" /><div class="jersey-fallback" style="display:none;">${this.renderFallbackJersey(
          player.team_color
        )}</div>`
      : this.renderFallbackJersey(player.team_color);

    // Availability indicator based on chance_of_playing
    // 0 = red (out), 25 = orange (unlikely), 50 = yellow (doubtful), 75 = light (slight doubt)
    const chance = player.chance_of_playing;
    let availabilityBar = "";
    if (chance === 0) {
      availabilityBar = '<div class="availability-bar chance-0"></div>';
    } else if (chance === 25) {
      availabilityBar = '<div class="availability-bar chance-25"></div>';
    } else if (chance === 50) {
      availabilityBar = '<div class="availability-bar chance-50"></div>';
    } else if (chance === 75) {
      availabilityBar = '<div class="availability-bar chance-75"></div>';
    }

    const projectedClass = player.projected_out ? "projected-out" : "";

    return `
      <div class="player-card ${changeClass} ${projectedClass}" data-player-id="${
      player.id
    }">
        ${availabilityBar}
        <div class="jersey">
          ${jerseyHtml}
          ${player.projected ? '<span class="auto-badge">AUTO</span>' : ""}
          ${player.projected_out ? '<span class="out-badge">OUT</span>' : ""}
        </div>
        <div class="player-name-tag">${this.escapeHtml(player.name)}</div>
        <div class="player-points-tag ${pointsClass} ${fixtureClass}">
          ${showFixture ? fixtureText : player.display_points ?? player.points}
        </div>
        ${events ? `<div class="player-events">${events}</div>` : ""}
        ${bonusBadge}
      </div>
    `;
  }

  // Jerseys are keyed by team short_name (stable across seasons, unlike
  // numeric team ids which reshuffle alphabetically every year). Missing
  // files (e.g. newly promoted clubs) fall back to the colored SVG shirt.
  getJerseyPath(teamShortName, position) {
    if (!teamShortName) {
      return null; // Will use fallback
    }
    const isGk = position === "GK";
    const ext = teamShortName === "LEE" && !isGk ? "png" : "webp";
    const suffix = isGk ? "-gk" : "";
    return `/static/jerseys/${teamShortName}${suffix}.${ext}`;
  }

  renderFallbackJersey(color) {
    return `
      <svg viewBox="0 0 50 50" xmlns="http://www.w3.org/2000/svg">
        <path d="M10 15 L10 45 L40 45 L40 15 L35 10 L30 12 L25 10 L20 12 L15 10 Z" 
              fill="${color || "#666"}" stroke="#333" stroke-width="1"/>
        <path d="M10 15 L5 20 L5 30 L10 28 Z" 
              fill="${color || "#666"}" stroke="#333" stroke-width="1"/>
        <path d="M40 15 L45 20 L45 30 L40 28 Z" 
              fill="${color || "#666"}" stroke="#333" stroke-width="1"/>
      </svg>
    `;
  }

  // ================== UTILITY METHODS ==================

  showLoading(show) {
    this.loadingOverlay.classList.toggle("hidden", !show);
  }

  showError(message) {
    this.errorMessage.textContent = message;
    this.errorToast.classList.remove("hidden");

    clearTimeout(this._errorToastTimer);
    this._errorToastTimer = setTimeout(() => {
      this.errorToast.classList.add("hidden");
    }, 5000);
  }

  escapeHtml(text) {
    if (!text) return "";
    const div = document.createElement("div");
    div.textContent = text;
    return div.innerHTML;
  }
}

// Initialize app when DOM is ready
document.addEventListener("DOMContentLoaded", () => {
  window.app = new FPLDraftApp();
});
