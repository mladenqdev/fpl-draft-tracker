// FPL Draft Tracker - Frontend JavaScript

class FPLDraftApp {
  constructor() {
    this.leagueId = null;
    this.currentTab = "standings";
    this.currentSubTab = "playerep";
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
    this.playerEpData = null;
    this.playerEpDataLoaded = false;

    this.init();
  }

  init() {
    // DOM elements
    this.leagueInput = document.getElementById("leagueId");
    this.loadBtn = document.getElementById("loadLeague");
    this.leagueInfo = document.getElementById("leagueInfo");
    this.leagueName = document.getElementById("leagueName");
    this.currentGw = document.getElementById("currentGw");
    this.standingsBody = document.getElementById("standingsBody");
    this.monthlyContainer = document.getElementById("monthlyContainer");
    this.benchStatsContainer = document.getElementById("benchStatsContainer");
    this.inFormContainer = document.getElementById("inFormContainer");
    this.fixturesContainer = document.getElementById("fixturesContainer");
    this.predictionsContainer = document.getElementById("predictionsContainer");
    this.playerEpResults = document.getElementById("playerEpResults");
    this.playerSearch = document.getElementById("playerSearch");
    this.epNextGw = document.getElementById("epNextGw");
    this.loadingOverlay = document.getElementById("loadingOverlay");
    this.errorToast = document.getElementById("errorToast");
    this.errorMessage = document.getElementById("errorMessage");

    // Event listeners
    this.loadBtn.addEventListener("click", () => this.loadLeague());
    this.leagueInput.addEventListener("keypress", (e) => {
      if (e.key === "Enter") this.loadLeague();
    });

    // Main tab switching
    document.querySelectorAll(".tab").forEach((tab) => {
      tab.addEventListener("click", () => this.switchTab(tab.dataset.tab));
    });

    // Sub-tab switching
    document.querySelectorAll(".sub-tab").forEach((tab) => {
      tab.addEventListener("click", () =>
        this.switchSubTab(tab.dataset.subtab)
      );
    });

    // Player search
    this.playerSearch.addEventListener("input", (e) => {
      this.handlePlayerSearch(e.target.value);
    });

    // Check for saved league ID or configured one
    this.checkConfig();
  }

  async checkConfig() {
    try {
      const response = await fetch("/api/config");
      const config = await response.json();

      if (config.configured && config.league_id) {
        this.leagueInput.value = config.league_id;
        this.loadLeague();
      } else {
        // Check localStorage
        const savedLeague = localStorage.getItem("fpl_league_id");
        if (savedLeague) {
          this.leagueInput.value = savedLeague;
        }
      }
    } catch (e) {
      console.error("Failed to check config:", e);
    }
  }

  async loadLeague() {
    const leagueId = this.leagueInput.value.trim();
    if (!leagueId) {
      this.showError("Please enter a league ID");
      return;
    }

    this.leagueId = leagueId;
    localStorage.setItem("fpl_league_id", leagueId);

    // Reset stats data when loading new league
    this.benchData = null;
    this.benchDataLoaded = false;
    this.predictionsData = null;
    this.predictionsDataLoaded = false;

    this.showLoading(true);

    try {
      // Load all data in parallel
      const [infoRes, standingsRes, monthlyRes, gwRes] = await Promise.all([
        fetch(`/api/league/${leagueId}/info`),
        fetch(`/api/league/${leagueId}/standings`),
        fetch(`/api/league/${leagueId}/monthly`),
        fetch("/api/gameweek/current"),
      ]);

      // Check for errors
      if (!infoRes.ok || !standingsRes.ok) {
        throw new Error(
          "Failed to load league data. Check if the league ID is correct."
        );
      }

      const [info, standings, monthly, gwData] = await Promise.all([
        infoRes.json(),
        standingsRes.json(),
        monthlyRes.json(),
        gwRes.json(),
      ]);

      // Update UI
      this.leagueName.textContent = info.name;
      this.currentGw.textContent = `GW ${gwData.current_gameweek || "-"}`;
      this.leagueInfo.classList.remove("hidden");

      this.standingsData = standings;
      this.monthlyData = monthly;

      this.renderStandings();
      this.renderMonthly();
    } catch (error) {
      this.showError(error.message);
    } finally {
      this.showLoading(false);
    }
  }

  async loadBenchData() {
    if (this.benchDataLoaded || !this.leagueId) return;

    this.benchStatsContainer.innerHTML = `
      <div class="loading-stats">
        <div class="spinner-small"></div>
        <p>Loading bench statistics... This may take a moment.</p>
      </div>
    `;

    try {
      const response = await fetch(`/api/league/${this.leagueId}/bench`);
      if (!response.ok) throw new Error("Failed to load bench statistics");

      this.benchData = await response.json();
      this.benchDataLoaded = true;
      this.renderBenchStats();
    } catch (error) {
      this.benchStatsContainer.innerHTML = `
        <p class="empty-state error-state">Failed to load bench statistics: ${error.message}</p>
      `;
    }
  }

  renderStandings() {
    if (!this.standingsData || !this.standingsData.length) {
      this.standingsBody.innerHTML =
        '<tr class="loading-row"><td colspan="5">No standings data available</td></tr>';
      return;
    }

    this.standingsBody.innerHTML = this.standingsData
      .map((entry) => {
        const movementIcon = this.getMovementIcon(entry.movement);
        const rankClass = entry.rank <= 3 ? `rank-${entry.rank}` : "";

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
                </tr>
            `;
      })
      .join("");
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
                            </tr>
                        </thead>
                        <tbody>
                            ${month.entries
                              .map((entry) => {
                                const rankClass =
                                  entry.rank <= 3
                                    ? `monthly-rank-${entry.rank}`
                                    : "";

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
    const rankClass = entry.rank <= 3 ? `rank-${entry.rank}` : "";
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

  switchTab(tabName) {
    this.currentTab = tabName;

    // Update tab buttons
    document.querySelectorAll(".tab").forEach((tab) => {
      tab.classList.toggle("active", tab.dataset.tab === tabName);
    });

    // Update tab content
    document.querySelectorAll(".tab-content").forEach((content) => {
      content.classList.toggle("active", content.id === `${tabName}-tab`);
    });

    // Lazy load player EP data when stats tab is selected
    if (tabName === "stats" && !this.playerEpDataLoaded) {
      this.loadPlayerEpData();
    }
  }

  switchSubTab(subTabName) {
    this.currentSubTab = subTabName;

    // Update sub-tab buttons
    document.querySelectorAll(".sub-tab").forEach((tab) => {
      tab.classList.toggle("active", tab.dataset.subtab === subTabName);
    });

    // Update sub-tab content
    document.querySelectorAll(".subtab-content").forEach((content) => {
      content.classList.toggle("active", content.id === `${subTabName}-subtab`);
    });

    // Load data when switching to sub-tabs
    if (subTabName === "playerep" && !this.playerEpDataLoaded) {
      this.loadPlayerEpData();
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
  }

  async loadPlayerEpData() {
    if (this.playerEpDataLoaded) return;

    this.playerEpResults.innerHTML = `
      <div class="loading-stats">
        <div class="spinner-small"></div>
        <p>Loading player data...</p>
      </div>
    `;

    try {
      const response = await fetch("/api/players/expected-points");
      if (!response.ok) throw new Error("Failed to load player data");

      this.playerEpData = await response.json();
      this.playerEpDataLoaded = true;
      this.epNextGw.textContent = this.playerEpData.next_gw;
      this.renderPlayerEp();
    } catch (error) {
      this.playerEpResults.innerHTML = `
        <p class="empty-state error-state">Failed to load player data: ${error.message}</p>
      `;
    }
  }

  async loadTeamPredictionsData() {
    if (this.predictionsDataLoaded || !this.leagueId) return;

    this.predictionsContainer.innerHTML = `
      <div class="loading-stats">
        <div class="spinner-small"></div>
        <p>Loading team predictions...</p>
      </div>
    `;

    try {
      const response = await fetch(`/api/league/${this.leagueId}/predictions`);
      if (!response.ok) throw new Error("Failed to load predictions");

      this.predictionsData = await response.json();
      this.predictionsDataLoaded = true;
      this.renderPredictions();
    } catch (error) {
      this.predictionsContainer.innerHTML = `
        <p class="empty-state error-state">Failed to load predictions: ${error.message}</p>
      `;
    }
  }

  renderPlayerEp(searchQuery = "") {
    if (!this.playerEpData || !this.playerEpData.players) {
      this.playerEpResults.innerHTML =
        '<p class="empty-state">No player data available</p>';
      return;
    }

    let players = this.playerEpData.players;
    const query = searchQuery.toLowerCase().trim();

    if (query) {
      // Filter by search query
      players = players.filter(
        (p) =>
          p.name.toLowerCase().includes(query) ||
          p.full_name.toLowerCase().includes(query) ||
          p.team.toLowerCase().includes(query)
      );
    }
    // Show up to 5 results
    players = players.slice(0, 5);

    if (players.length === 0) {
      this.playerEpResults.innerHTML = `
        <p class="no-results">No players found for "${this.escapeHtml(
          searchQuery
        )}"</p>
      `;
      return;
    }

    const title = query
      ? `Results for "${this.escapeHtml(searchQuery)}"`
      : "Top 5 Expected Points";

    this.playerEpResults.innerHTML = `
      <div class="player-ep-list">
        <div class="ep-list-header">${title}</div>
        ${players
          .map((p, idx) => this.renderPlayerEpRow(p, query ? null : idx + 1))
          .join("")}
      </div>
    `;
  }

  renderPlayerEpRow(player, rank = null) {
    const posClass = `pos-${player.position.toLowerCase()}`;
    const epClass =
      player.ep_next >= 6 ? "ep-high" : player.ep_next >= 4 ? "ep-med" : "";
    const injuryIcon =
      player.chance_of_playing !== null && player.chance_of_playing < 100
        ? `<span class="injury-flag" title="${
            player.news || "Doubt"
          }">⚠️</span>`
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
          </span>
        </div>
        <span class="ep-points">${player.ep_next}</span>
      </div>
    `;
  }

  handlePlayerSearch(query) {
    if (!this.playerEpDataLoaded) return;
    this.renderPlayerEp(query);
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
        <p class="predictions-info">Predicted points for GW ${nextGw}</p>
        <p class="predictions-note">⚠️ Based on last known lineup (GW ${
          this.predictionsData.current_gw
        })</p>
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
    const rankClass = entry.rank <= 3 ? `rank-${entry.rank}` : "";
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

    this.inFormContainer.innerHTML = `
      <div class="loading-stats">
        <div class="spinner-small"></div>
        <p>Loading in-form players...</p>
      </div>
    `;

    try {
      const response = await fetch("/api/players/in-form?gws=5&top=10");
      if (!response.ok) throw new Error("Failed to load in-form players");

      this.inFormData = await response.json();
      this.inFormDataLoaded = true;
      this.renderInFormPlayers();
    } catch (error) {
      this.inFormContainer.innerHTML = `
        <p class="empty-state error-state">Failed to load in-form players: ${error.message}</p>
      `;
    }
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
    const rankClass = player.rank <= 3 ? `rank-${player.rank}` : "";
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

    this.fixturesContainer.innerHTML = `
      <div class="loading-stats">
        <div class="spinner-small"></div>
        <p>Loading fixtures...</p>
      </div>
    `;

    try {
      const response = await fetch("/api/fixtures/difficulty?gws=3");
      if (!response.ok) throw new Error("Failed to load fixtures");

      this.fixturesData = await response.json();
      this.fixturesDataLoaded = true;
      this.renderFixtures();
    } catch (error) {
      this.fixturesContainer.innerHTML = `
        <p class="empty-state error-state">Failed to load fixtures: ${error.message}</p>
      `;
    }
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

  showLoading(show) {
    this.loadingOverlay.classList.toggle("hidden", !show);
  }

  showError(message) {
    this.errorMessage.textContent = message;
    this.errorToast.classList.remove("hidden");

    setTimeout(() => {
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
