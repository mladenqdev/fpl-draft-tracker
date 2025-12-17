// FPL Draft Tracker - Frontend JavaScript

class FPLDraftApp {
  constructor() {
    this.leagueId = null;
    this.currentTab = "standings";
    this.standingsData = null;
    this.monthlyData = null;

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
    this.loadingOverlay = document.getElementById("loadingOverlay");
    this.errorToast = document.getElementById("errorToast");
    this.errorMessage = document.getElementById("errorMessage");

    // Event listeners
    this.loadBtn.addEventListener("click", () => this.loadLeague());
    this.leagueInput.addEventListener("keypress", (e) => {
      if (e.key === "Enter") this.loadLeague();
    });

    // Tab switching
    document.querySelectorAll(".tab").forEach((tab) => {
      tab.addEventListener("click", () => this.switchTab(tab.dataset.tab));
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
        const remainingGws = totalGws - playedGws;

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
