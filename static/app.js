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

// Per-manager palette, assigned by entry id order. It covers 16 managers:
// the second eight are a lighter tier picked to sit as far from the first
// eight as possible. Sixteen hues cannot all be told apart by color
// alone, so every line also carries an initials badge. The highlighted line
// always uses the accent.
const RACE_COLORS = [
  "#059669",
  "#d97706",
  "#7c3aed",
  "#db2777",
  "#0284c7",
  "#ca8a04",
  "#dc2626",
  "#4b5563",
  "#67e8f9",
  "#fde047",
  "#f9a8d4",
  "#d946ef",
  "#84cc16",
  "#a78bfa",
  "#06b6d4",
  "#a16207",
];

const RACE_MODES = {
  gap: { label: "Behind the leader", axis: "Points behind the leader" },
  place: { label: "Place", axis: "Place in the table" },
};

// Interactive race chart, used by the season and legacy views.
// `root` holds a `.race-toggle` and a `.race-body` element, `data` is
// `{gws, series}` as served by /story. Charts given the same `state` object
// share their mode and highlighted team.
class RaceChart {
  constructor(root, data, { state, preferredEntry, escapeHtml }) {
    this.root = root;
    this.state = state;
    this.preferredEntry = preferredEntry;
    this.escapeHtml = escapeHtml;
    this.gws = data.gws.map(Number);
    this.toggleEl = root.querySelector(".race-toggle");
    this.bodyEl = root.querySelector(".race-body");

    // Color follows the entry id order, not the array order, so a manager
    // keeps one color although monthly entries arrive sorted by rank.
    const ids = data.series.map((s) => Number(s.entry_id)).sort((a, b) => a - b);
    const last = this.gws.length - 1;
    this.series = data.series
      .map((s) => ({
        id: Number(s.entry_id),
        name: s.entry_name,
        initials: RaceChart.initials(s.manager || s.entry_name),
        color: RACE_COLORS[ids.indexOf(Number(s.entry_id)) % RACE_COLORS.length],
        total: s.cumulative.map(Number),
        gap: this.gws.map(
          (_, i) =>
            s.cumulative[i] - Math.max(...data.series.map((o) => o.cumulative[i]))
        ),
        place: this.gws.map(
          (_, i) =>
            1 +
            data.series.filter((o) => o.cumulative[i] > s.cumulative[i]).length
        ),
      }))
      .sort((a, b) => b.total[last] - a.total[last]);

    this.abort = new AbortController();
    this.width = 0;
    this.state.charts.add(this);
    this.build();

    this.resizeObserver = new ResizeObserver(() => this.onResize());
    this.resizeObserver.observe(this.plotEl);
    this.render();
  }

  destroy() {
    this.abort.abort();
    this.resizeObserver.disconnect();
    clearTimeout(this.resizeTimer);
    this.state.charts.delete(this);
    this.toggleEl.innerHTML = "";
    this.bodyEl.innerHTML = "";
  }

  static initials(name) {
    const words = name.trim().split(/\s+/);
    const letters =
      words.length > 1
        ? [...words[0]][0] + [...words[words.length - 1]][0]
        : [...words[0]].slice(0, 2).join("");
    return letters.toUpperCase();
  }

  // White initials vanish on the light tier of the palette
  static isLight(hex) {
    const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
    return 0.299 * r + 0.587 * g + 0.114 * b > 150;
  }

  static lighten(hex, amount) {
    const channels = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
    return `rgb(${channels
      .map((c) => Math.round(c + (255 - c) * amount))
      .join(",")})`;
  }

  static ordinal(n) {
    return n + ({ 1: "st", 2: "nd", 3: "rd" }[n] ?? "th");
  }

  // Monotone cubic (Fritsch-Carlson tangents): the curve never leaves the
  // range of its two neighbouring points, so it cannot rise above the leader.
  static curve(points) {
    const n = points.length;
    const f = (v) => v.toFixed(1);
    let d = `M${f(points[0].x)},${f(points[0].y)}`;
    if (n < 2) return d;

    const slopes = points
      .slice(1)
      .map((p, i) => (p.y - points[i].y) / (p.x - points[i].x));
    const tangents = points.map((_, i) => {
      if (i === 0 || i === n - 1) return 0;
      const [a, b] = [slopes[i - 1], slopes[i]];
      if (a * b <= 0) return 0;
      return Math.sign(a) * Math.min(2 * Math.abs(a), 2 * Math.abs(b), Math.abs(a + b) / 2);
    });
    if (n === 2) {
      tangents.fill(slopes[0]);
    } else {
      tangents[0] = (3 * slopes[0] - tangents[1]) / 2;
      tangents[n - 1] = (3 * slopes[n - 2] - tangents[n - 2]) / 2;
    }

    for (let i = 1; i < n; i++) {
      const [p, q] = [points[i - 1], points[i]];
      const h = (q.x - p.x) / 3;
      d += `C${f(p.x + h)},${f(p.y + tangents[i - 1] * h)} ${f(q.x - h)},${f(
        q.y - tangents[i] * h
      )} ${f(q.x)},${f(q.y)}`;
    }
    return d;
  }

  get highlightId() {
    const has = (id) => this.series.some((s) => s.id === id);
    if (has(this.state.highlight)) return this.state.highlight;
    const preferred = this.preferredEntry();
    return has(preferred) ? preferred : this.series[0].id;
  }

  build() {
    this.toggleEl.innerHTML = Object.entries(RACE_MODES)
      .map(
        ([mode, { label }]) =>
          `<button type="button" class="race-toggle-btn" data-mode="${mode}">${label}</button>`
      )
      .join("");
    this.bodyEl.innerHTML = `
      <div class="race-plot">
        <div class="race-svg"></div>
        <div class="race-tooltip hidden"></div>
      </div>
      <div class="race-chips" role="group" aria-label="Highlighted team">
        ${this.series
          .map(
            (s) => `
          <button type="button" class="race-chip" data-entry="${s.id}">
            <span class="race-chip-avatar" style="border-color:${
              s.color
            }">${this.escapeHtml(s.initials)}</span>
            <span class="race-chip-name">${this.escapeHtml(s.name)}</span>
          </button>`
          )
          .join("")}
      </div>
    `;
    this.plotEl = this.bodyEl.querySelector(".race-plot");
    this.svgHost = this.bodyEl.querySelector(".race-svg");
    this.tooltip = this.bodyEl.querySelector(".race-tooltip");

    const { signal } = this.abort;
    const update = (changes) => {
      Object.assign(this.state, changes);
      this.state.charts.forEach((chart) => chart.render());
    };
    this.toggleEl.querySelectorAll("button").forEach((btn) =>
      btn.addEventListener("click", () => update({ mode: btn.dataset.mode }), {
        signal,
      })
    );
    this.bodyEl.querySelectorAll(".race-chip").forEach((btn) =>
      btn.addEventListener(
        "click",
        () => update({ highlight: Number(btn.dataset.entry) }),
        { signal }
      )
    );

    this.svgHost.addEventListener("click", (e) => this.showAt(e.clientX), {
      signal,
    });
    this.svgHost.addEventListener(
      "pointermove",
      (e) => {
        if (e.pointerType === "mouse") this.showAt(e.clientX);
      },
      { signal }
    );
    this.svgHost.addEventListener(
      "pointerleave",
      (e) => {
        if (e.pointerType === "mouse") this.hideTooltip();
      },
      { signal }
    );
    document.addEventListener(
      "pointerdown",
      (e) => {
        if (!this.svgHost.contains(e.target)) this.hideTooltip();
      },
      { signal }
    );
  }

  onResize() {
    const width = this.plotEl.clientWidth;
    if (width === this.width) return;
    clearTimeout(this.resizeTimer);
    if (!width) {
      // Hidden tab: forget the size so coming back always redraws
      this.width = 0;
    } else if (!this.width) {
      this.render();
    } else {
      this.resizeTimer = setTimeout(() => this.render(), 120);
    }
  }

  layout(width) {
    const { mode } = this.state;
    const narrow = width < 600;
    const lastIdx = this.gws.length - 1;

    let ticks;
    if (mode === "place") {
      ticks = this.series.map((_, i) => i + 1);
    } else {
      const lowest = -Math.min(...this.series.flatMap((s) => s.gap));
      const step =
        [1, 2, 5, 10, 20, 25, 50, 100, 200, 250, 500].find(
          (s) => s >= lowest / 7
        ) ?? 1000;
      const steps = Math.max(1, Math.ceil(lowest / step));
      ticks = Array.from({ length: steps + 1 }, (_, i) => (i ? -i * step : 0));
    }

    const badgeR = narrow ? 12 : 13;
    const heroR = narrow ? 16 : 17;
    const plotH = narrow ? 290 : 310;
    const top = heroR + 5;
    const bottom = top + plotH;
    const span = ticks[ticks.length - 1] - ticks[0] || 1;
    const y = (v) => top + ((v - ticks[0]) / span) * plotH;

    const badges = this.series.map((s) => {
      const lineY = y(s[mode][lastIdx]);
      return { s, lineY, y: lineY, r: s.id === this.highlightId ? heroR : badgeR };
    });
    this.spreadBadges(badges, top, bottom);
    const spread = badges.some((b) => Math.abs(b.y - b.lineY) > 1);

    const longestTick = Math.max(
      ...ticks.map((t) => String(mode === "place" ? RaceChart.ordinal(t) : t).length)
    );
    const left = Math.max(narrow ? 50 : 58, 32 + longestTick * 7);
    const right = width - (spread ? heroR * 2 + 26 : narrow ? 26 : 34);
    const x = (i) => (lastIdx ? left + (i / lastIdx) * (right - left) : right);
    const badgeX = right + (spread ? heroR + 18 : 0);

    const colW = lastIdx ? (right - left) / lastIdx : right - left;
    const rotate = colW < 44;
    const every = rotate ? Math.ceil(22 / colW) : 1;
    const height = bottom + (rotate ? 58 : 44);

    return { mode, width, height, ticks, top, bottom, left, right, x, y, badges, badgeX, spread, rotate, every, colW };
  }

  spreadBadges(badges, top, bottom) {
    const sorted = [...badges].sort((a, b) => a.y - b.y);
    for (let pass = 0; pass < 200; pass++) {
      let moved = false;
      for (let i = 1; i < sorted.length; i++) {
        const [a, b] = [sorted[i - 1], sorted[i]];
        const overlap = a.r + b.r + 3 - (b.y - a.y);
        if (overlap > 0.1) {
          a.y -= overlap / 2;
          b.y += overlap / 2;
          moved = true;
        }
      }
      for (const b of sorted) b.y = Math.min(bottom, Math.max(top, b.y));
      if (!moved) return;
    }
  }

  render() {
    const { mode } = this.state;
    const heroId = this.highlightId;
    this.toggleEl
      .querySelectorAll("button")
      .forEach((b) => b.setAttribute("aria-pressed", b.dataset.mode === mode));
    this.bodyEl
      .querySelectorAll(".race-chip")
      .forEach((b) =>
        b.setAttribute("aria-pressed", Number(b.dataset.entry) === heroId)
      );
    this.hideTooltip();

    const width = this.plotEl.clientWidth;
    this.width = width;
    if (!width) return;

    const g = (this.geom = this.layout(width));
    const hero = this.series.find((s) => s.id === heroId);
    const others = this.series.filter((s) => s !== hero);
    const path = (s) =>
      RaceChart.curve(s[mode].map((v, i) => ({ x: g.x(i), y: g.y(v) })));

    const grid = g.ticks
      .map(
        (v) => `
        <line x1="${g.left - 8}" x2="${g.right}" y1="${g.y(v)}" y2="${g.y(v)}" class="race-grid" />
        <text x="${g.left - 13}" y="${g.y(v) + 4}" class="race-axis-label" text-anchor="end">${
          mode === "place" ? RaceChart.ordinal(v) : v
        }</text>`
      )
      .join("");

    const xLabelY = g.bottom + 36;
    const xLabels = this.gws
      .map((gw, i) => {
        if (i % g.every) return "";
        const lx = g.x(i);
        return g.rotate
          ? `<text transform="translate(${lx + 5},${g.bottom + 26}) rotate(-50)" class="race-axis-label" text-anchor="end">GW${gw}</text>`
          : `<text x="${lx}" y="${xLabelY}" class="race-axis-label" text-anchor="middle">GW${gw}</text>`;
      })
      .join("");

    const dimLines = others
      .map(
        (s) =>
          `<path d="${path(s)}" class="race-line" stroke="${RaceChart.lighten(
            s.color,
            0.35
          )}" />`
      )
      .join("");

    // The glow is stacked translucent strokes because Safari does not
    // reliably apply CSS drop-shadow to elements inside an SVG.
    const heroPath = path(hero);
    const heroLine = [17, 15, 13, 11, 9, 7, 5]
      .map((w) => `<path d="${heroPath}" class="race-glow" stroke-width="${w}" />`)
      .concat(`<path d="${heroPath}" class="race-line-hero" />`)
      .join("");
    const heroDots = hero[mode]
      .map(
        (v, i) =>
          `<circle cx="${g.x(i)}" cy="${g.y(v)}" r="3.6" class="race-dot" />`
      )
      .join("");

    const badges = [...g.badges]
      .sort((a, b) => (a.s === hero) - (b.s === hero))
      .map(({ s, lineY, y, r }) => {
        const isHero = s === hero;
        const connector = g.spread
          ? `<line x1="${g.right}" y1="${lineY}" x2="${g.badgeX}" y2="${y}" class="${
              isHero ? "race-line-hero" : "race-line"
            }" stroke="${RaceChart.lighten(s.color, 0.35)}" />`
          : "";
        return `${connector}
        <circle cx="${g.badgeX}" cy="${y}" r="${r - 1}" fill="${s.color}" class="race-badge${
          isHero ? " hero" : ""
        }" stroke="${RaceChart.lighten(s.color, 0.45)}" />
        <text x="${g.badgeX}" y="${y}" dy="0.36em" class="race-badge-text${
          isHero ? " hero" : ""
        }${RaceChart.isLight(s.color) ? " on-light" : ""}" text-anchor="middle">${this.escapeHtml(s.initials)}</text>`;
      })
      .join("");

    const midY = (g.top + g.bottom) / 2;
    this.svgHost.innerHTML = `
      <svg viewBox="0 0 ${width} ${g.height}" height="${g.height}" class="race-chart" role="img">
        ${grid}
        ${xLabels}
        <text transform="translate(10,${midY}) rotate(-90)" class="race-axis-label" text-anchor="middle">${
          RACE_MODES[mode].axis
        }</text>
        ${dimLines}
        ${heroLine}
        ${heroDots}
        ${badges}
        <g class="race-markers"></g>
      </svg>
    `;
    const last = this.gws.length - 1;
    this.svgHost.firstElementChild.setAttribute(
      "aria-label",
      `${RACE_MODES[mode].axis} after GW${this.gws[last]}. ${this.series
        .map((s) => `${s.name}: ${this.describe(s, last)}`)
        .join(", ")}`
    );
  }

  describe(s, i) {
    if (this.state.mode === "place") return RaceChart.ordinal(s.place[i]);
    return s.gap[i] === 0 ? "leader" : `${s.gap[i]} pts`;
  }

  showAt(clientX) {
    const g = this.geom;
    if (!g) return;
    const px = clientX - this.svgHost.getBoundingClientRect().left;
    const reach = Math.max(20, g.colW / 2);
    if (px < g.left - reach || px > g.badgeX + reach) {
      this.hideTooltip();
      return;
    }
    const last = this.gws.length - 1;
    const i = Math.max(0, Math.min(last, Math.round((px - g.left) / g.colW)));
    if (i === this.activeIdx) return;
    this.activeIdx = i;

    const heroId = this.highlightId;
    const order = [...this.series].sort((a, b) => b.total[i] - a.total[i]);
    this.tooltip.innerHTML = `
      <div class="race-tooltip-title">GW${this.gws[i]}</div>
      ${order
        .map(
          (s) => `
        <div class="race-tooltip-row${s.id === heroId ? " hero" : ""}">
          <span class="race-tooltip-name">${this.escapeHtml(s.name)}</span>
          <span class="race-tooltip-value">: ${this.describe(s, i)}</span>
        </div>`
        )
        .join("")}
    `;
    this.tooltip.classList.remove("hidden");

    this.svgHost.querySelector(".race-markers").innerHTML = order
      .sort((a, b) => (a.id === heroId) - (b.id === heroId))
      .map(
        (s) =>
          `<circle cx="${g.x(i)}" cy="${g.y(s[g.mode][i])}" r="${
            s.id === heroId ? 6.5 : 5.5
          }" class="race-marker${s.id === heroId ? " hero" : ""}" fill="${RaceChart.lighten(
            s.color,
            0.2
          )}" />`
      )
      .join("");

    const { offsetWidth: w, offsetHeight: h } = this.tooltip;
    const px0 = g.x(i);
    const wanted = px0 + 12 + w <= g.width ? px0 + 12 : px0 - 12 - w;
    const hero = this.series.find((s) => s.id === heroId);
    const left = Math.max(0, Math.min(g.width - w, wanted));
    const top = Math.max(0, Math.min(g.bottom - h, g.y(hero[g.mode][i]) + 10));
    this.tooltip.style.left = `${left}px`;
    this.tooltip.style.top = `${top}px`;
  }

  hideTooltip() {
    this.activeIdx = null;
    this.tooltip.classList.add("hidden");
    const markers = this.svgHost.querySelector(".race-markers");
    if (markers) markers.innerHTML = "";
  }
}

class FPLDraftApp {
  constructor() {
    this.leagueId = null;
    // Replaced whenever a league is opened, so that a slow answer can tell it
    // was asked for on behalf of the league before
    this.leagueSession = {};
    // The server-configured league is the "home" league: cash + legacy are
    // agreements specific to it and hide for any other (guest) league
    this.homeLeagueId = "";
    this.isHomeLeague = true;
    this.currentTab = "standings";
    this.currentStandingsSubTab = "season";
    this.currentStatsSubTab = "playerdata";
    this.standingsData = null;
    this.monthlyData = null;
    this.monthlyError = null;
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
    this.raceLoad = null;
    this.raceCharts = new Set();
    this.liveRaceState = this.newRaceState();
    this.transfersData = null;
    this.transfersDataLoaded = false;
    this.transfersManagerFilter = null;
    this.playerDataCache = {};
    this.playerCardCache = {}; // element id -> promise of the card data
    this.missingPlayerPhotos = new Set(); // player codes with no photo
    this.playerCard = null;
    this.playerData = null;
    this.playerDataFilter = "available";
    this.playerSortBy = "ep_next";
    this.playerPositionFilters = ["GK", "DEF", "MID", "FWD"];
    // Temporary filter state (for modal)
    this.tempPlayerSortBy = "ep_next";
    this.tempPlayerPositionFilters = ["GK", "DEF", "MID", "FWD"];
    this.playerSearchTimer = null;

    // Games tab state
    this.gamesData = null;
    this.selectedGw = null;
    this.gamesCache = {};
    this.gamesRequest = 0;

    // Live tab state
    this.liveData = null;
    this.liveEntryId = null;
    this.livePollTimer = null;
    this.livePollIsInterval = false;
    this.lastLivePoints = {};
    // Counts loads and refreshes alike: only the answer to the newest applies
    this.liveRequest = 0;

    // Live tab segments (Pick team / Waivers need a linked FPL account,
    // Scout team does not)
    this.currentLiveSubTab = "live";
    this.fplLinkConfig = null;
    this.fplLink = { entryId: null };
    // Replaced on every league load, so async code compares it to spot
    // stale responses
    this.scoutTeam = {};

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
    this.cashNotice = document.getElementById("cashNotice");
    this.monthlyContainer = document.getElementById("monthlyContainer");
    this.legacyContainer = document.getElementById("legacyContainer");
    this.benchStatsContainer = document.getElementById("benchStatsContainer");
    this.draftContainer = document.getElementById("draftContainer");
    this.raceCard = document.getElementById("raceCard");
    this.raceRecordsCard = document.getElementById("raceRecordsCard");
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
        } else if (tab.closest(".live-sub-tabs")) {
          this.switchLiveSubTab(tab.dataset.subtab);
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
    this.setupPlayerCardLinks();

    // Live push notifications bell
    this.setupNotifyButton();

    // Scroll hints (fade + chevron) for horizontally scrollable sub-tabs
    this.setupSubTabScrollHints();

    // Tap na push notifikaciju dok je app vec otvoren - SW javi porukom da
    // predjemo na Live (fragment-navigacija ne okida popstate)
    if ("serviceWorker" in navigator) {
      navigator.serviceWorker.addEventListener("message", (e) => {
        if (e.data?.type === "open-live") {
          this.currentLiveSubTab = "live";
          this.switchTab("live");
        }
      });
    }

    // Pause live polling while the app is backgrounded (PWA battery/data);
    // refresh immediately on return
    document.addEventListener("visibilitychange", () => {
      if (document.hidden) {
        this.stopLivePolling();
      } else if (this.currentTab === "live" && this.liveEntryId) {
        this.refreshLiveData();
        this.loadFplView();
      }
      if (!document.hidden && this.currentTab === "live") this.loadScoutTeam();
    });

    this.setupFplLink();
    this.setupScoutTeam();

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

    document.addEventListener("keydown", (e) => {
      if (this.playerModal.classList.contains("hidden")) return;
      if (e.key === "Escape") this.closePlayerModal();
      if (e.key === "Tab") this.keepFocusInPlayerModal(e);
    });

    const cardActions = {
      retry: () => this.loadPlayerCard(),
      choose: () => this.choosePlayerCard(),
    };
    this.playerModalBody.addEventListener("click", (e) => {
      const el = e.target.closest("[data-card-action]");
      if (el) cardActions[el.dataset.cardAction]();
    });
  }

  // Marks an element as a way into the player card. `ref` is "id:<Draft
  // element id>" or "code:<permanent player code>".
  playerCardAttrs(ref, { code, name, position, team }) {
    const attr = (value) => this.escapeAttr(value);
    return `data-card-ref="${attr(ref)}" data-card-code="${attr(code)}" data-card-name="${attr(name)}" data-card-pos="${attr(position)}" data-card-team="${attr(team)}" role="button" tabindex="0" aria-haspopup="dialog"`;
  }

  setupPlayerCardLinks() {
    const open = (el) => {
      const [kind, value] = el.dataset.cardRef.split(":");
      const code = Number(el.dataset.cardCode) || null;
      this.openPlayerCard({
        player: {
          id: kind === "id" ? Number(value) : null,
          code: kind === "code" ? Number(value) : code,
          web_name: el.dataset.cardName,
          position: el.dataset.cardPos,
          team: el.dataset.cardTeam,
          status: "a",
        },
        opener: `[data-card-ref="${el.dataset.cardRef}"]`,
        openerEl: el,
      });
    };
    document.addEventListener("click", (e) => {
      const el = e.target.closest("[data-card-ref]");
      if (el) open(el);
    });
    document.addEventListener("keydown", (e) => {
      if (e.key !== "Enter" && e.key !== " ") return;
      if (!e.target.matches?.("[data-card-ref]")) return;
      e.preventDefault();
      open(e.target);
    });
  }

  keepFocusInPlayerModal(e) {
    const buttons = [...this.playerModal.querySelectorAll("button")];
    const first = buttons[0];
    const last = buttons[buttons.length - 1];
    const active = document.activeElement;
    if (!buttons.includes(active) || active === (e.shiftKey ? first : last)) {
      e.preventDefault();
      (e.shiftKey ? last : first).focus();
    }
  }

  showPlayerModal(html, isCard = false) {
    this.playerModalBody.innerHTML = html;
    this.playerModal.classList.toggle("is-card", isCard);
    this.playerModal.classList.remove("hidden");
    document.documentElement.classList.add("player-modal-open");
    this.playerModal
      .querySelector(".player-modal-content")
      .focus({ preventScroll: true });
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

    this.showPlayerModal(this.renderPlayerModalContent(player));
  }

  closePlayerModal() {
    this.playerModal.classList.add("hidden");
    document.documentElement.classList.remove("player-modal-open");
    if (!this.playerCard) return;
    const { opener, openerEl, openerView } = this.playerCard;
    this.playerCard = null;
    // Looked up again only when the list was re-rendered meanwhile, and in the
    // same view: other tabs may list the same player
    const target = openerEl?.isConnected
      ? openerEl
      : (openerView ?? document).querySelector(opener);
    target?.focus({ preventScroll: true });
  }

  renderPlayerModalContent(player) {
    const jerseyPath = this.getJerseyPath(player.team, player.position);
    const jerseyHtml = jerseyPath
      ? `<img src="${this.escapeAttr(jerseyPath)}" alt="${this.escapeAttr(
          player.team
        )}" class="jersey-img" onerror="this.style.display='none';this.nextElementSibling.style.display='block';"><div class="jersey-fallback" style="display:none;">${this.renderFallbackJersey(
          player.team_color
        )}</div>`
      : this.renderFallbackJersey(player.team_color);
    const photoHtml = this.renderPlayerPhoto(player.code, jerseyHtml);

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
          <span class="modal-stat-value ${s.class || ""}">${this.escapeHtml(s.value)}</span>
        </div>
      `
      )
      .join("");

    return `
      <div class="modal-player-header">
        <div class="modal-player-jersey">${photoHtml}</div>
        <div class="modal-player-info">
          <h3>${this.escapeHtml(player.full_name || player.name)}</h3>
          <div class="modal-player-meta">${this.escapeHtml(
            player.position
          )} · ${this.escapeHtml(player.team_name || player.team)}</div>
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
        <div class="points-value">${this.escapeHtml(player.points)}</div>
        <div class="points-label">Points${
          player.multiplier > 1 ? ` (×${Number(player.multiplier)})` : ""
        }</div>
      </div>
      <div class="modal-stat-item full-width" style="margin-bottom: 12px;">
        <span class="modal-stat-label">vs ${this.escapeHtml(opponent)}</span>
        <span class="modal-stat-value">${this.escapeHtml(matchStatus)}</span>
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
      this.closePlayerModal();
      this.restoreTabFromUrl();
    });
  }

  restoreTabFromUrl(visualOnly = false) {
    // The app opens on the season table when the address names no tab, so
    // that is where going back to such an address leads
    const hash =
      window.location.hash.slice(1) || (visualOnly ? "" : "standings/season");
    if (!hash) return;

    const parts = hash.split("/");
    const mainTab = parts[0];
    // Old links to the removed Race sub-tab: the chart now lives on Season
    const subTab = parts[1] === "race" ? "season" : parts[1];

    // Valid main tabs
    const validTabs = ["standings", "games", "stats", "live"];
    if (validTabs.includes(mainTab)) {
      // Applied by initLiveTab, which both paths below lead to
      if (mainTab === "live") {
        this.currentLiveSubTab = ["pick", "waivers", "scout"].includes(subTab)
          ? subTab
          : "live";
      }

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
      } else if (mainTab === "live" && this.currentTab === "live") {
        // Back and forward between the Live segments: the tab is already
        // running, so nothing is reloaded or resubscribed
        this.renderFplLink();
        this.loadFplView();
      } else {
        this.switchTab(mainTab, false);
        if (mainTab === "standings" && subTab) {
          const validStandingsSubTabs = [
        "season",
        "monthly",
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
    } else if (
      this.currentTab === "live" &&
      this.currentLiveSubTab !== "live"
    ) {
      hash += "/" + this.currentLiveSubTab;
    }
    history.pushState(null, "", "#" + hash);
  }

  async checkConfig() {
    try {
      const response = await fetch("/api/config");
      const config = await response.json();
      if (!response.ok) {
        // Read as settings, an error body would make every league the home one
        this.showError(this.serverMessage(config) || "The app could not start");
        return;
      }
      this.homeLeagueId = String(config.home_league_id ?? config.league_id ?? "");
      this.vapidPublicKey = config.vapid_public_key || "";
      this.pushBackendEnabled = !!config.push_enabled;
      this.fplLinkConfig = config.fpl_link || null;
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
        }" data-league-id="${this.escapeAttr(c.id)}">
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

    // Newer load wins: a slower response for a previously selected league
    // must not overwrite this one's data (chip switching)
    const loadSeq = (this._leagueLoadSeq = (this._leagueLoadSeq ?? 0) + 1);
    document.getElementById("leagueChooser")?.classList.add("hidden");
    document.body.classList.remove("choosing-league");

    // With a league on screen nothing changes until the new one is here: when
    // it fails to load, the old one stays, complete. Without one the tabs get
    // the id at once, they may load even if the standings do not.
    const isSwitch = !!this.standingsData;
    if (!isSwitch) this.enterLeague(leagueId);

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
        const body = await failed.json().catch(() => null);
        throw new Error(
          this.serverMessage(body) ||
            "Failed to load league data. Check if the league ID is correct."
        );
      }

      const [info, standings, monthly, gwData] = await Promise.all([
        infoRes.json(),
        standingsRes.json(),
        this.readMonthly(monthlyRes),
        gwRes.json(),
      ]);

      if (loadSeq !== this._leagueLoadSeq) return;
      if (!Array.isArray(standings)) {
        throw new Error(
          this.serverMessage(standings) || "Failed to load league data."
        );
      }
      if (isSwitch) this.enterLeague(leagueId);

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
      Object.assign(this, monthly);
      if (!standings.some((e) => e.entry_id === this.liveEntryId)) {
        this.liveEntryId = null;
      }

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

  // Points the app at a league and drops everything that belonged to the one
  // before, answers still on their way included
  enterLeague(leagueId) {
    this.leagueId = leagueId;
    this.leagueSession = {};
    this.isHomeLeague = !this.homeLeagueId || leagueId === this.homeLeagueId;

    this.benchData = null;
    this.benchDataLoaded = false;
    this.predictionsData = null;
    this.predictionsDataLoaded = false;
    this.draftData = null;
    this.draftDataLoaded = false;
    this.raceData = null;
    this.raceDataLoaded = false;
    this.raceLoad = null;
    this.destroyRaceCharts(this.raceCard);
    this.raceRecordsCard.classList.add("hidden");
    this.liveRaceState.highlight = null;
    this.transfersData = null;
    this.transfersDataLoaded = false;
    this.transfersManagerFilter = null;
    this.playerData = null;
    this.playerDataCache = {};
    this.playerCardCache = {};
    this.scoutTeam = {};
    this.stopLivePolling();
    this.liveRequest++;
    this.liveData = null;
    this.lastLivePoints = {};

    document.body.classList.toggle("guest-league", !this.isHomeLeague);
    if (this.isHomeLeague) return;
    // Legacy is home-league only; bounce guests onto Season
    if (this.currentStandingsSubTab === "legacy") {
      this.switchStandingsSubTab("season");
    }
    // Pick team, Waivers and Scout team are home-league only too
    if (this.currentLiveSubTab !== "live") {
      this.currentLiveSubTab = "live";
      if (this.currentTab === "live") {
        history.replaceState(null, "", "#live");
      }
    }
    this.syncFplLink();
  }

  // The monthly points, or why there are none. Without them the standings
  // still show, with no cash: an error body must never be read as months.
  async readMonthly(response) {
    const body = await response?.json().catch(() => null);
    const monthlyData = response?.ok && Array.isArray(body) ? body : null;
    return {
      monthlyData,
      monthlyError: monthlyData
        ? null
        : this.serverMessage(body) || "Monthly points could not be loaded.",
    };
  }

  async reloadMonthly() {
    const session = this.leagueSession;
    const response = await fetch(`/api/league/${this.leagueId}/monthly`).catch(
      () => null
    );
    const monthly = await this.readMonthly(response);
    if (session !== this.leagueSession) return;
    Object.assign(this, monthly);
    this.renderStandings();
    this.renderMonthly();
  }

  loadCurrentTabData() {
    // Trigger data loading based on current tab/subtab
    if (this.currentTab === "games") {
      this.loadGamesData();
    }
    if (
      this.currentTab === "standings" &&
      this.currentStandingsSubTab === "season"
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

  // Our routes answer { error: "..." }; the hosting platform puts an object there
  serverMessage(body) {
    return typeof body?.error === "string" ? body.error : "";
  }

  // GET that only ever returns data: a refusal, an error body whatever its
  // status, and a page instead of JSON all throw, with the server's reason if
  // it gave one
  async fetchJson(url) {
    const response = await fetch(url);
    const body = await response.json().catch(() => null);
    if (!response.ok || !body || body.error) {
      throw new Error(this.serverMessage(body));
    }
    return body;
  }

  showLoadError(container, label, reason, retry) {
    container.innerHTML = `
      <div class="load-error">
        <p class="empty-state error-state" role="alert">${this.escapeHtml(
          reason ? `${label}: ${reason}` : label
        )}</p>
        <button class="btn" type="button">Try again</button>
      </div>
    `;
    container.querySelector("button").addEventListener("click", (e) => {
      e.currentTarget.disabled = true;
      retry();
    });
  }

  // Shared shape of the tab loaders: spinner into the container, one GET,
  // hand the payload to onData, and on any failure an error with a way to
  // `retry` in the same container. An answer for a league that has been left
  // is dropped, unless isCurrent says otherwise. The caller keeps its own
  // already-loaded guard, so this always fetches.
  async _fetchTabData({
    container,
    loadingText,
    url,
    errorLabel,
    onData,
    retry,
    session = this.leagueSession,
    isCurrent = () => session === this.leagueSession,
  }) {
    container.innerHTML = `
      <div class="loading-stats">
        <div class="spinner-small"></div>
        <p>${loadingText}</p>
      </div>
    `;

    try {
      const data = await this.fetchJson(url);
      if (isCurrent()) onData(data);
    } catch (error) {
      if (!isCurrent()) return;
      this.showLoadError(container, errorLabel, error.message, retry);
    }
  }

  async loadBenchData() {
    if (this.benchDataLoaded || !this.leagueId) return;

    await this._fetchTabData({
      container: this.benchStatsContainer,
      loadingText: "Loading bench statistics... This may take a moment.",
      url: `/api/league/${this.leagueId}/bench`,
      errorLabel: "Failed to load bench statistics",
      retry: () => this.loadBenchData(),
      onData: (data) => {
        this.benchData = data;
        this.renderBenchStats();
        this.benchDataLoaded = true;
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
      retry: () => this.loadDraftData(),
      onData: (data) => {
        this.draftData = data;
        this.renderDraftRecap();
        this.draftDataLoaded = true;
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
            Unlock after GW${Number(draftData.hindsight_from_gw)} — once enough of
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
            Pick #${Number(topSteal.pick)} → finished #${Number(topSteal.points_rank)} of all
            drafted players (${this.escapeHtml(topSteal.season_points)} pts) — ${this.escapeHtml(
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
            Pick #${Number(topBust.pick)} → finished #${Number(topBust.points_rank)} of ${
                rounds.length * managers.length
              } drafted
            (${this.escapeHtml(topBust.season_points)} pts) — ${this.escapeHtml(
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
                  `${this.escapeHtml(m.manager.split(" ")[0])}: ${this.escapeHtml(m.total_drafted_points)}`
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
              <div class="draft-cell ${cellClass}" title="Pick #${Number(pick.pick)}">
                <span class="draft-pick-name">${this.escapeHtml(
                  pick.name
                )} ${markers}</span>
                <span class="draft-pick-meta">
                  <span class="ep-pos ${this.posClass(pick.position)}">${this.escapeHtml(
              pick.position
            )}</span>
                  <span class="draft-pick-team">${this.escapeHtml(pick.team)}</span>
                  ${
                    seasonStarted
                      ? `<span class="draft-pick-pts">${this.escapeHtml(pick.season_points)} pts</span>`
                      : ""
                  }
                </span>
              </div>`;
          })
          .join("");

        return `
          <div class="draft-round-divider">Round ${Number(roundData.round)}</div>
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
    if (this.raceDataLoaded || this.raceLoad || !this.leagueId) return;

    // Identifies this request, so a slow answer for a league the user has
    // already switched away from is dropped
    const load = (this.raceLoad = {});
    this.destroyRaceCharts(this.raceCard);
    this.raceRecordsCard.classList.add("hidden");

    await this._fetchTabData({
      container: this.raceCard.querySelector(".race-body"),
      loadingText: "Loading season race...",
      url: `/api/league/${this.leagueId}/story`,
      errorLabel: "Failed to load season race",
      retry: () => this.loadRaceData(),
      isCurrent: () => this.raceLoad === load,
      onData: (data) => {
        this.raceData = data;
        this.renderRace();
        this.raceDataLoaded = true;
      },
    });

    if (this.raceLoad === load) this.raceLoad = null;
  }

  renderRace() {
    const showEmpty = (text) => {
      this.raceCard.querySelector(".race-body").innerHTML =
        `<p class="empty-state">${text}</p>`;
    };

    if (!this.raceData?.series?.length) {
      showEmpty("No race data available");
      return;
    }
    if (!this.raceData.gws?.length) {
      showEmpty("The race starts once GW1 has been played");
      return;
    }

    this.mountRaceChart(this.raceCard, this.raceData);

    const records = this.renderRaceRecords(this.raceData);
    this.raceRecordsCard.querySelector(".race-records").innerHTML = records;
    this.raceRecordsCard.classList.toggle("hidden", !records);
  }

  newRaceState() {
    return { mode: "gap", highlight: null, charts: new Set() };
  }

  mountRaceChart(
    root,
    data,
    {
      state = this.liveRaceState,
      preferredEntry = () => Number(localStorage.getItem("fpl_default_team")),
    } = {}
  ) {
    this.raceCharts.add(
      new RaceChart(root, data, {
        state,
        preferredEntry,
        escapeHtml: this.escapeHtml,
      })
    );
  }

  // Must run before the markup around a chart is replaced: each chart holds a
  // document listener and a ResizeObserver
  destroyRaceCharts(container) {
    for (const chart of this.raceCharts) {
      if (!container.contains(chart.root)) continue;
      chart.destroy();
      this.raceCharts.delete(chart);
    }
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
        value: `${r.weeks_at_top[0].manager.split(" ")[0]}: ${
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

  async loadTransfersData() {
    if (this.transfersDataLoaded || !this.leagueId) return;

    await this._fetchTabData({
      container: this.transfersContainer,
      loadingText: "Loading transfer history... This may take a moment.",
      url: `/api/league/${this.leagueId}/transactions`,
      errorLabel: "Failed to load transfer history",
      retry: () => this.loadTransfersData(),
      onData: (data) => {
        this.transfersData = data;
        this.renderTransfers();
        this.transfersDataLoaded = true;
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
            +${Number(bestPickup.net_gain)} pts vs ${this.escapeHtml(
                bestPickup.player_out.name
              )} (GW${Number(bestPickup.start_gw)}–${Number(bestPickup.end_gw)}) — ${this.escapeHtml(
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
            ${Number(worstDrop.points_after_drop)} pts after being dropped in GW${Number(
                worstDrop.gw
              )} — ${this.escapeHtml(worstDrop.manager)}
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
                  `${this.escapeHtml(m.manager.split(" ")[0])}: ${Number(m.total_moves)}`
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
                <td class="col-num">${Number(m.total_moves)}</td>
                <td class="col-num">${Number(m.accepted)}</td>
                <td class="col-num">${
                  m.waiver_success_rate !== null
                    ? this.escapeHtml(m.waiver_success_rate) + "%"
                    : "—"
                }</td>
                <td class="col-num net-gain ${
                  m.total_net_gain >= 0 ? "positive" : "negative"
                }">${m.total_net_gain >= 0 ? "+" : ""}${Number(m.total_net_gain)}</td>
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
          }" data-manager-filter="${Number(m.entry_id)}">${this.escapeHtml(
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
        <div class="transfer-gw-header">Gameweek ${Number(group.gw)}</div>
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
                      }">${t.net_gain >= 0 ? "+" : ""}${Number(t.net_gain)}</span>`
                    : ""
                  : '<span class="transfer-denied-label">Denied</span>'
              }
            </div>
            <div class="transfer-moves">
              <span class="transfer-in" ${this.playerCardAttrs(`id:${t.player_in.id}`, t.player_in)}>⬆ ${this.escapeHtml(
                t.player_in.name
              )} <span class="transfer-player-meta">${this.escapeHtml(
              t.player_in.position
            )} · ${this.escapeHtml(t.player_in.team)}</span></span>
              <span class="transfer-out" ${this.playerCardAttrs(`id:${t.player_out.id}`, t.player_out)}>⬇ ${this.escapeHtml(
                t.player_out.name
              )} <span class="transfer-player-meta">${this.escapeHtml(
              t.player_out.position
            )} · ${this.escapeHtml(t.player_out.team)}</span></span>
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
    this.renderCashNotice();

    this.standingsBody.innerHTML = this.standingsData
      .map((entry) => {
        const movementIcon = this.getMovementIcon(entry.movement);
        const rankClass = this.rankClass(entry.rank);
        const cash = seasonCash[entry.entry_id] ?? 0;
        const cashCell = this.monthlyError
          ? '<td class="cash-cell unavailable">n/a</td>'
          : `<td class="cash-cell ${this.cashClass(cash)}">${this.formatCash(
              cash
            )}</td>`;

        return `
                <tr class="${rankClass}">
                    <td>
                        <div class="rank-cell">
                            <span class="rank-number">${Number(entry.rank)}</span>
                            <span class="movement ${this.escapeAttr(
                              entry.movement
                            )}">${movementIcon}</span>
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
                    <td class="gw-points">${this.escapeHtml(entry.gw_points)}</td>
                    <td class="total-points">${this.escapeHtml(entry.total_points)}</td>
                    ${cashCell}
                </tr>
            `;
      })
      .join("");
  }

  // Under the season table: without it a missing sum would pass for a zero
  renderCashNotice() {
    if (!this.cashNotice) return;
    this.cashNotice.classList.toggle("hidden", !this.monthlyError);
    this.cashNotice.innerHTML = this.monthlyError
      ? `<span>Cash is unavailable: the monthly points did not load.</span>
        <button class="btn" type="button">Try again</button>`
      : "";
    this.cashNotice.querySelector("button")?.addEventListener("click", (e) => {
      e.currentTarget.disabled = true;
      this.reloadMonthly();
    });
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
    return rank <= 3 ? `rank-${Number(rank)}` : "";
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
    this.destroyRaceCharts(this.legacyContainer);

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
    this.destroyRaceCharts(this.legacyContainer);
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
          <div class="card legacy-detail-card" id="legacyRace">
            <div class="card-header race-header">
              <h3>Season Race</h3>
              <div class="race-toggle" role="group" aria-label="Race view"></div>
            </div>
            <div class="race-body"></div>
          </div>
          <div class="card legacy-detail-card">
            <div class="card-header"><h3>Season Records</h3></div>
            ${this.renderRaceRecords(snap.story)}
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
        this.mountRaceChart(
          document.getElementById("legacyRace"),
          snap.story,
          {
            state: this.newRaceState(),
            // The podium is the agreed result; points alone miss tie-breaks
            preferredEntry: () =>
              snap.story.series.find(
                (s) =>
                  s.manager?.toLowerCase() === champion?.manager.toLowerCase()
              )?.entry_id ?? null,
          }
        );
      }
      document
        .getElementById("legacyBackBtn")
        .addEventListener("click", () => this.renderLegacy());
    } catch (error) {
      this.destroyRaceCharts(this.legacyContainer);
      this.legacyContainer.innerHTML = `
        <p class="empty-state error-state">
          Failed to load season recap: ${this.escapeHtml(error.message)}
        </p>
        <button class="legacy-back-btn" onclick="app.renderLegacy()">‹ All seasons</button>
      `;
    }
  }

  async loadGamesData(gw = null) {
    const request = ++this.gamesRequest;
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
      const data = await this.fetchJson(gw ? `/api/games/${gw}` : "/api/games");
      if (request !== this.gamesRequest) return;

      this.gamesData = data;
      this.selectedGw = this.gamesData.selected_gw;

      if (this.gamesData.selected_gw !== this.gamesData.current_gw) {
        this.gamesCache[this.gamesData.selected_gw] = this.gamesData;
      }

      this.renderGames();
      this.renderDeadlines();
    } catch (error) {
      if (request !== this.gamesRequest) return;
      this.showLoadError(
        this.gamesContainer,
        "Failed to load fixtures",
        error.message,
        () => this.loadGamesData(gw)
      );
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
    const badge = (shortName) => {
      const name = this.escapeAttr(shortName);
      return `<img class="team-badge" src="/static/badges/${name}.svg" alt="${name}" onerror="this.style.display='none'">`;
    };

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
                    <span class="score-num">${this.escapeHtml(homeScore)}</span>
                    <span class="score-sep"></span>
                    <span class="score-num">${this.escapeHtml(awayScore)}</span>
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
                  ${clickable ? `data-fixture-id="${Number(f.id)}"` : ""}>
                  <div class="team home">
                    <span class="team-name">${this.escapeHtml(f.home_team_short)}</span>
                    ${badge(f.home_team_short)}
                  </div>
                  <div class="game-center">${scoreOrTime}</div>
                  <div class="team away">
                    ${badge(f.away_team_short)}
                    <span class="team-name">${this.escapeHtml(f.away_team_short)}</span>
                  </div>
                </div>
                <div class="game-stats-container" id="game-stats-${Number(f.id)}"></div>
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
      const data = await this.fetchJson(`/api/fixture/${fixtureId}/stats`);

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
        <span class="score-num">${Number(data.home_score ?? 0)}</span>
        <span class="score-sep"></span>
        <span class="score-num">${Number(data.away_score ?? 0)}</span>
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
        this.escapeHtml(
          showValue ? `${p.player_name} (${p.value})` : p.player_name
        );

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
        this.escapeHtml(
          p.value > 1 ? `${p.player_name} ×${p.value}` : p.player_name
        );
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

    const { gw_deadline, waivers_deadline, gw } = this.gamesData.deadlines;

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
          <span class="deadline-label">GW${Number(gw)} Deadline</span>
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
    if (this.monthlyError) {
      this.showLoadError(
        this.monthlyContainer,
        this.isHomeLeague
          ? `${this.monthlyError} Cash is hidden until the points load.`
          : this.monthlyError,
        "",
        () => this.reloadMonthly()
      );
      return;
    }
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
                        <h3>${this.escapeHtml(month.month_name)}</h3>
                        <div class="monthly-header-right">
                            <span class="gws-summary">${Number(playedGws)}/${Number(totalGws)} GWs</span>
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
                                    ? `monthly-rank-${Number(entry.rank)}`
                                    : "";
                                const cash = monthComplete
                                  ? this.monthCash(month, entry)
                                  : null;

                                return `
                                    <tr>
                                        <td class="monthly-rank ${rankClass}">${Number(
                                  entry.rank
                                )}</td>
                                        <td>${this.escapeHtml(
                                          entry.entry_name
                                        )}</td>
                                        <td class="manager-name">${this.escapeHtml(
                                          entry.player_name
                                        )}</td>
                                        <td class="monthly-points">${this.escapeHtml(
                                          entry.total_points
                                        )}</td>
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
        <p class="bench-info">Data through GW ${Number(currentGw)}</p>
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
      ? `<span class="worst-pts">${this.escapeHtml(entry.worst_gw_points)}</span><span class="worst-gw-num">GW${Number(entry.worst_gw)}</span>`
      : "-";

    return `
      <tr class="bench-row ${rankClass}" data-entry-id="${Number(entry.entry_id)}">
        <td>
          <div class="rank-cell">
            <span class="rank-number">${Number(entry.rank)}</span>
          </div>
        </td>
        <td>
          <div class="team-name">${this.escapeHtml(entry.entry_name)}</div>
        </td>
        <td>
          <div class="manager-name">${this.escapeHtml(entry.player_name)}</div>
        </td>
        <td class="bench-total">${this.escapeHtml(entry.total_bench_points)}</td>
        <td class="bench-avg">${this.escapeHtml(entry.avg_bench_points)}</td>
        <td class="bench-worst">${worstGwDisplay}</td>
      </tr>
      <tr class="bench-details hidden" id="details-${Number(entry.entry_id)}">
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
                  <span class="gw-num">GW${Number(gw.gw)}</span>
                  <span class="gw-pts">${this.escapeHtml(gw.bench_points)}</span>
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

    if (tabName === "standings" && this.currentStandingsSubTab === "season") {
      this.loadRaceData();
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

    if (subTabName === "season") {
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
      retry: () => this.loadPlayerData(),
      onData: (data) => {
        this.playerData = data;
        this.playerDataNextGw.textContent = data.next_gw;
        this.renderPlayerData();
        this.updatePlayerDataTitle();
        this.playerDataCache.all = data; // Cache the full dataset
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

    // Still loading or failed: keep the spinner or the error
    if (!this.playerData) return;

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
    this.playerPositionFilters = this.tempPlayerPositionFilters;

    // Still loading or failed: keep the spinner or the error
    if (this.playerData) {
      this.renderPlayerData();
      this.updatePlayerDataTitle();
    }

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
      retry: () => this.loadTeamPredictionsData(),
      onData: (data) => {
        this.predictionsData = data;
        this.renderPredictions();
        this.predictionsDataLoaded = true;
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
    return this.playerPositionFilters;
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
    const posClass = this.posClass(player.position);
    const injuryIcon =
      player.chance_of_playing !== null && player.chance_of_playing < 100
        ? `<span class="injury-flag" title="${this.escapeAttr(
            player.news || "Doubt"
          )}">⚠️</span>`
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

    const cardAttrs = player.code
      ? this.playerCardAttrs(`code:${player.code}`, player)
      : "";

    return `
      <div class="player-ep-row ${epClass}" ${cardAttrs}>
        ${rank ? `<span class="ep-rank">${rank}</span>` : ""}
        <div class="ep-player-info">
          <span class="ep-player-name">${this.escapeHtml(
            player.name
          )} ${injuryIcon}</span>
          <span class="ep-player-meta">
            <span class="ep-pos ${posClass}">${this.escapeHtml(player.position)}</span>
            <span class="ep-team">${this.escapeHtml(player.team)}</span>
            ${ownedChip}
          </span>
        </div>
        <span class="ep-points">${this.escapeHtml(displayValue)}</span>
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
        <p class="predictions-info">Predicted points for GW ${this.escapeHtml(
          nextGw
        )} (based on GW ${this.escapeHtml(
          this.predictionsData.current_gw
        )} lineup)</p>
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
      <tr class="prediction-row ${rankClass}" data-entry-id="${Number(entry.entry_id)}">
        <td>
          <div class="rank-cell">
            <span class="rank-number">${Number(entry.rank)}</span>
          </div>
        </td>
        <td>
          <div class="team-name">${this.escapeHtml(entry.entry_name)}</div>
        </td>
        <td>
          <div class="manager-name">${this.escapeHtml(entry.player_name)}</div>
        </td>
        <td class="predicted-pts">${this.escapeHtml(entry.predicted_points)}</td>
        <td class="bench-ep">${this.escapeHtml(entry.bench_points)}</td>
        <td class="flags-cell">${flagDisplay}</td>
      </tr>
      <tr class="prediction-details hidden" id="pred-details-${Number(entry.entry_id)}">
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
                <h4>🔥 High xP on Bench</h4>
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
    const posClass = this.posClass(player.position);
    const epClass =
      player.ep_next >= 6 ? "ep-high" : player.ep_next >= 4 ? "ep-med" : "";
    const highlightClass = highlighted ? "chip-highlighted" : "";
    const injuryIcon =
      player.chance_of_playing !== null && player.chance_of_playing < 100
        ? `<span class="injury-flag" title="${this.escapeAttr(
            player.news || "Doubt"
          )}">⚠️</span>`
        : "";

    return `
      <div class="player-chip ${posClass} ${epClass} ${highlightClass}" ${
        player.id ? this.playerCardAttrs(`id:${player.id}`, player) : ""
      }>
        <span class="chip-name">${this.escapeHtml(player.name)}</span>
        <span class="chip-team">${this.escapeHtml(player.team)}</span>
        <span class="chip-ep">${this.escapeHtml(player.ep_next)}</span>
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
      retry: () => this.loadInFormData(),
      isCurrent: () => true,
      onData: (data) => {
        this.inFormData = data;
        this.renderInFormPlayers();
        this.inFormDataLoaded = true;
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
    if (!gwRange.length) {
      this.inFormContainer.innerHTML =
        '<p class="empty-state">No form until GW1 has been played</p>';
      return;
    }

    this.inFormContainer.innerHTML = `
      <div class="inform-summary">
        <p class="inform-info">Based on GW ${Number(gwRange[0])} - GW ${Number(
      gwRange[gwRange.length - 1]
    )}</p>
      </div>
      <div class="table-container">
        <table class="inform-table">
          <thead>
            <tr>
              <th class="col-rank">#</th>
              <th class="col-player">Player</th>
              <th class="col-team">Team</th>
              ${gwRange
                .map((gw) => `<th class="col-gw-pts">GW${Number(gw)}</th>`)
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
    const posClass = this.posClass(player.position);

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
        return `<td class="gw-pts ${ptsClass}">${this.escapeHtml(pts)}</td>`;
      })
      .join("");

    return `
      <tr class="${rankClass}" ${this.playerCardAttrs(`id:${player.player_id}`, player)}>
        <td>
          <div class="rank-cell">
            <span class="rank-number">${Number(player.rank)}</span>
          </div>
        </td>
        <td>
          <div class="player-info">
            <span class="player-name">${this.escapeHtml(player.name)}</span>
            <span class="player-pos ${posClass}">${this.escapeHtml(player.position)}</span>
          </div>
        </td>
        <td class="player-team">${this.escapeHtml(player.team)}</td>
        ${gwCells}
        <td class="inform-total">${this.escapeHtml(player.total_points)}</td>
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
      retry: () => this.loadFixturesData(),
      isCurrent: () => true,
      onData: (data) => {
        this.fixturesData = data;
        this.renderFixtures();
        this.fixturesDataLoaded = true;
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
    if (!upcomingGws.length) {
      this.fixturesContainer.innerHTML =
        '<p class="empty-state">No gameweeks left this season</p>';
      return;
    }

    this.fixturesContainer.innerHTML = `
      <div class="fixtures-summary">
        <p class="fixtures-info">Showing GW ${Number(upcomingGws[0])} - GW ${Number(
      upcomingGws[upcomingGws.length - 1]
    )}</p>
      </div>
      <div class="table-container">
        <table class="fixtures-table">
          <thead>
            <tr>
              <th class="col-rank">#</th>
              <th class="col-team">Team</th>
              ${upcomingGws
                .map((gw) => `<th class="col-fixture">GW${Number(gw)}</th>`)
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

        return `<td class="fixture-cell ${diffClass}">${this.escapeHtml(fixture.opponent)} ${homeAway}</td>`;
      })
      .join("");

    const avgClass = this.getDifficultyClass(Math.round(team.avg_difficulty));

    return `
      <tr class="${rankClass}">
        <td>
          <div class="rank-cell">
            <span class="rank-number">${Number(team.rank)}</span>
          </div>
        </td>
        <td class="team-cell">${this.escapeHtml(team.team_name)}</td>
        ${fixtureCells}
        <td class="avg-cell ${avgClass}">${this.escapeHtml(team.avg_difficulty)}</td>
      </tr>
    `;
  }

  posClass(position) {
    return `pos-${this.escapeAttr(position.toLowerCase())}`;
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
    this.syncFplLink();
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
            <option value="${Number(entry.entry_id)}" ${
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
          this.syncFplLink();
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

    const request = ++this.liveRequest;
    this.stopLivePolling();
    this.showLiveSpinner();
    try {
      const data = await this.fetchLiveTeam();
      if (request !== this.liveRequest) return;

      this.liveData = data;
      this.renderPitch();
      this.updateLiveStatus(true);
      this.scheduleLivePolling();
    } catch (error) {
      if (request !== this.liveRequest) return;
      console.error("Error loading live data:", error);
      this.showLoadError(
        document.getElementById("livePitchContainer"),
        "Failed to load live data",
        error.message,
        () => this.loadLiveData()
      );
      this.updateLiveStatus(false);
    } finally {
      if (request === this.liveRequest) this.hideLiveSpinner();
    }
  }

  fetchLiveTeam() {
    return this.fetchJson(`/api/league/${this.leagueId}/live/${this.liveEntryId}`);
  }

  // An answer can arrive after the user has left Live or put the app in the
  // background; coming back to either loads and schedules anew
  isLiveOnScreen() {
    return this.currentTab === "live" && !document.hidden;
  }

  // Decides when the next refresh happens based on the gameweek's fixtures:
  // live game -> 30s; kickoff within 45min -> 2min; kickoff later -> one-shot
  // wake-up at kickoff-45min; everything finished or no fixtures -> no polling.
  scheduleLivePolling() {
    this.stopLivePolling();
    if (!this.isLiveOnScreen()) return;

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
    if (!this.isLiveOnScreen()) return;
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
    const request = ++this.liveRequest;
    this.showLiveSpinner();
    try {
      const data = await this.fetchLiveTeam();
      if (request !== this.liveRequest) return;

      // Check for point changes
      const changes = this.detectPointChanges(data);

      this.liveData = data;
      this.renderPitch(changes);
      this.updateLiveStatus(true);
      this.scheduleLivePolling();
    } catch (error) {
      if (request !== this.liveRequest) return;
      // Keep the stale pitch visible, but be honest about the connection
      console.error("Error refreshing live data:", error);
      this.updateLiveStatus(false);
      this.scheduleLiveRetry();
    } finally {
      if (request === this.liveRequest) this.hideLiveSpinner();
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
            <span class="pitch-points">${this.escapeHtml(data.total_points)}</span>
            <span class="pitch-formation">${this.escapeHtml(data.formation)}</span>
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
          <div class="bench-title">Bench (${this.escapeHtml(data.bench_points)} pts)</div>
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
        ? `<div class="bonus-badge ${provisionalClass}">+${Number(player.bonus)}</div>`
        : "";

    // Get jersey image path
    const jerseyPath = this.getJerseyPath(player.team, player.position);
    const jerseyHtml = jerseyPath
      ? `<img src="${this.escapeAttr(jerseyPath)}" alt="${this.escapeAttr(
          player.team
        )}" class="jersey-img" onerror="this.style.display='none';this.nextElementSibling.style.display='block';" /><div class="jersey-fallback" style="display:none;">${this.renderFallbackJersey(
          player.team_color
        )}</div>`
      : this.renderFallbackJersey(player.team_color);
    const photoHtml = this.renderPlayerPhoto(player.code, jerseyHtml);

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
      <div class="player-card ${changeClass} ${projectedClass} ${
      bonusBadge ? "has-bonus" : ""
    }" data-player-id="${Number(player.id)}">
        ${availabilityBar}
        <div class="jersey">
          ${photoHtml}
          ${player.projected ? '<span class="auto-badge">AUTO</span>' : ""}
          ${player.projected_out ? '<span class="out-badge">OUT</span>' : ""}
        </div>
        <div class="player-name-tag">${this.escapeHtml(player.name)}</div>
        <div class="player-points-tag ${pointsClass} ${fixtureClass}">
          ${this.escapeHtml(
            showFixture ? fixtureText : player.display_points ?? player.points
          )}
        </div>
        ${events ? `<div class="player-events">${events}</div>` : ""}
        ${bonusBadge}
      </div>
    `;
  }

  // Jerseys are keyed by team short_name (stable across seasons, unlike
  // numeric team ids which reshuffle alphabetically every year). Missing
  // files (e.g. newly promoted clubs) fall back to the colored SVG shirt.
  // Photos sit on the Premier League's image server under the permanent
  // player code. The jersey stays in the markup behind the photo (hidden by
  // CSS) and shows by itself once a missing photo removes its <img>.
  renderPlayerPhoto(code, jerseyHtml, small = false) {
    if (!Number.isInteger(code) || this.missingPlayerPhotos.has(code)) {
      return jerseyHtml;
    }
    const size = small ? "40x40" : "110x140";
    return `<img class="player-photo" src="https://resources.premierleague.com/premierleague25/photos/players/${size}/${code}.png" alt="" loading="lazy" decoding="async" data-code="${code}" onerror="app.playerPhotoFailed(this)" />${jerseyHtml}`;
  }

  playerPhotoFailed(img) {
    this.missingPlayerPhotos.add(Number(img.dataset.code));
    img.remove();
  }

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
    const fill = this.escapeAttr(color || "#666");
    return `
      <svg viewBox="0 0 50 50" xmlns="http://www.w3.org/2000/svg">
        <path d="M10 15 L10 45 L40 45 L40 15 L35 10 L30 12 L25 10 L20 12 L15 10 Z" 
              fill="${fill}" stroke="#333" stroke-width="1"/>
        <path d="M10 15 L5 20 L5 30 L10 28 Z" 
              fill="${fill}" stroke="#333" stroke-width="1"/>
        <path d="M40 15 L45 20 L45 30 L40 28 Z" 
              fill="${fill}" stroke="#333" stroke-width="1"/>
      </svg>
    `;
  }

  // ================== FPL ACCOUNT LINK ==================
  // Links the selected team to its real FPL Draft account (PKCE login on
  // premierleague.com, code pasted back by hand). Everything here renders
  // outside #liveContainer so live polling never re-renders it.
  // this.fplLink holds all state for the selected team and is replaced when
  // the team changes, so async code compares it to spot stale responses.

  setupFplLink() {
    const section = document.getElementById("fplSection");
    if (!section) return;

    const actions = {
      open: () => this.openFplConnect(),
      close: () => this.updateFplLink({ open: false, error: "", input: "" }),
      paste: () => this.pasteFplCode(),
      "ask-disconnect": () => this.updateFplLink({ confirming: true }),
      "cancel-disconnect": () => this.updateFplLink({ confirming: false }),
      disconnect: () => this.disconnectFpl(),

      "reload-team": () => this.loadFplTeam(),
      "tap-player": (id) => this.tapFplPlayer(id),
      "reset-pick": () => this.resetFplLineup(),
      "save-pick": () => this.saveFplLineup(),

      "reload-waivers": () => this.loadFplTransactions(),
      "claim-up": (index) => this.moveFplClaim(index, -1),
      "claim-down": (index) => this.moveFplClaim(index, 1),
      "claim-remove": (index) => this.removeFplClaim(index),
      "reset-waivers": () => this.resetFplClaims(),
      "save-waivers": () => this.saveFplClaims(),

      "picker-open": () => this.openFplPicker(),
      "picker-close": () => this.closeFplPicker(),
      "picker-back": () => this.backFplPicker(),
      "picker-pos": (_, el) => this.filterFplPicker({ pos: el.dataset.pos }),
      "picker-more": () => {
        this.fplLink.picker.shown += 30;
        this.renderFplPickerResults();
      },
      "picker-reload": () => this.loadFplFreeAgents(),
      "player-card": (id, el) => this.openPickerPlayerCard(id, el),
      "pick-out": (id) => this.pickFplPlayerOut(id),
      sign: () => this.signFplFreeAgent(),
    };
    section.addEventListener("click", (e) => {
      const el = e.target.closest("[data-fpl-action]");
      if (el) actions[el.dataset.fplAction](Number(el.dataset.id), el);
    });
    section.addEventListener("input", (e) => {
      if (e.target.id === "fplLinkInput") this.fplLink.input = e.target.value;
      if (e.target.id === "fplPickerSearch") {
        Object.assign(this.fplLink.picker, { query: e.target.value, shown: 30 });
        this.renderFplPickerResults();
      }
    });
    section.addEventListener("change", (e) => {
      if (e.target.id === "fplPickerSort") {
        Object.assign(this.fplLink.picker, { sort: e.target.value, shown: 30 });
        this.renderFplPickerResults();
      }
    });
    section.addEventListener("submit", (e) => {
      e.preventDefault();
      this.submitFplCode(this.fplLink.input);
    });
    this.setupFplPickCardHold(section);
  }

  // A tap on a Pick team tile swaps, so the player card opens on a right
  // click (or the keyboard's menu key) and on a finger held down. iOS sends
  // no contextmenu for a long press, Android does: both ways end in open().
  setupFplPickCardHold(section) {
    const HOLD_MS = 500;
    const MOVE_PX = 10;
    let hold = null;
    const tileOf = (e) => e.target.closest?.(".fpl-pick-card");
    const cancel = () => {
      clearTimeout(hold?.timer);
      hold = null;
    };
    // The card opens under a finger that is still down. Until that touch is
    // over, the browser's own long press (menu, word selection) and the click
    // of lifting the finger would land on the card, so they are dropped.
    let afterHold = false;
    const setAfterHold = (on) => {
      afterHold = on;
      document.documentElement.classList.toggle("fpl-touch-held", on);
    };
    const drop = (e) => {
      e.preventDefault();
      e.stopPropagation();
    };
    const open = (el, byTouch) => {
      cancel();
      if (this.playerCard?.openerEl === el) return;
      setAfterHold(byTouch);
      this.openPickPlayerCard(Number(el.dataset.id), el);
    };

    document.addEventListener("pointerdown", () => setAfterHold(false), true);
    document.addEventListener(
      "click",
      (e) => {
        if (!afterHold) return;
        setAfterHold(false);
        drop(e);
      },
      true
    );
    document.addEventListener(
      "contextmenu",
      (e) => {
        if (afterHold) drop(e);
      },
      true
    );
    section.addEventListener("pointerdown", (e) => {
      cancel();
      const el = tileOf(e);
      if (!el || e.pointerType === "mouse") return;
      hold = {
        x: e.clientX,
        y: e.clientY,
        timer: setTimeout(() => open(el, true), HOLD_MS),
      };
    });
    document.addEventListener("pointermove", (e) => {
      if (!hold) return;
      if (Math.hypot(e.clientX - hold.x, e.clientY - hold.y) > MOVE_PX) cancel();
    });
    document.addEventListener("pointerup", cancel);
    document.addEventListener("pointercancel", cancel);
    section.addEventListener("contextmenu", (e) => {
      const el = tileOf(e);
      if (!el) return;
      e.preventDefault();
      open(el, !!hold);
    });
  }

  isFplLinkAvailable() {
    return (
      !!this.fplLinkConfig?.enabled &&
      this.isHomeLeague &&
      !!this.standingsData?.length
    );
  }

  // Pick team and Waivers belong to the FPL account connected on this
  // device, whichever team the Live view is showing. Until one is connected
  // the id is only a hint for the server about which team to try first.
  getFplEntryId() {
    const ids = this.standingsData.map((e) => e.entry_id);
    const linked = ids.filter((id) => this.getFplLinkKey(id));
    const preferred = [
      Number(localStorage.getItem("fpl_default_team")),
      this.liveEntryId,
    ];
    return (
      preferred.find((id) => linked.includes(id)) ??
      linked[0] ??
      preferred.find((id) => ids.includes(id)) ??
      ids[0]
    );
  }

  getFplLinkKey(entryId) {
    return localStorage.getItem("fpl_link_" + entryId);
  }

  // Call whenever the league or the connected account may have changed. An
  // open connect panel and unsaved edits survive as long as the team stays
  // the same.
  syncFplLink() {
    const entryId = this.isFplLinkAvailable() ? this.getFplEntryId() : null;
    if (this.fplLink.entryId !== entryId) this.fplLink = { entryId };
    this.renderFplLink();
    this.loadFplView();
  }

  switchLiveSubTab(subTabName, updateUrl = true) {
    if (this.fplLink.message?.view === this.currentLiveSubTab) {
      this.fplLink.message = null;
    }
    this.currentLiveSubTab = subTabName;
    if (updateUrl) this.updateUrl();
    this.renderFplLink();
    this.loadFplView();
  }

  // The segment on screen: the Scout team only needs the home league, Pick team
  // and Waivers also need the FPL link feature
  getLiveView() {
    if (this.currentLiveSubTab === "scout") return this.isHomeLeague ? "scout" : "live";
    return this.fplLink.entryId ? this.currentLiveSubTab : "live";
  }

  // Refetches what the visible segment shows, never on top of unsaved edits
  loadFplView() {
    const link = this.fplLink;
    const view = this.getLiveView();
    if (view === "scout") {
      this.loadScoutTeam();
      return;
    }
    if (view === "live" || link.saving) return;
    if (!this.getFplLinkKey(link.entryId)) return;

    if (view === "pick" && !link.teamLoading && !this.isFplLineupDirty()) {
      this.loadFplTeam();
    }
    if (
      view === "waivers" &&
      !link.txLoading &&
      !link.picker &&
      !this.areFplClaimsDirty()
    ) {
      this.loadFplTransactions();
    }
  }

  updateFplLink(changes) {
    Object.assign(this.fplLink, changes);
    this.renderFplLink();
  }

  // The server may rotate tokens on any call, so requests never overlap.
  // Without a body it is a GET.
  fplRequest(path, body) {
    const run = async () => {
      let response;
      try {
        response = await fetch(
          "/api/fpl/" + path,
          body && {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(body),
          }
        );
      } catch {
        throw new Error("Could not reach the server. Try again.");
      }
      const data = await response.json().catch(() => null);
      if (data?.diagnostics) {
        console.info("[fpl-link]", path, data.diagnostics);
      }
      if (!response.ok || !data) {
        const error = new Error(
          data?.error || "Something went wrong. Try again."
        );
        error.code = data?.code;
        throw error;
      }
      return data;
    };
    const result = (this._fplQueue ?? Promise.resolve()).then(run);
    this._fplQueue = result.catch(() => {});
    return result;
  }

  // Request on behalf of the connected team. A dead link drops the key and
  // replaces this.fplLink, so callers see their own link as stale.
  async fplTeamRequest(path, body = {}) {
    const link = this.fplLink;
    const key = this.getFplLinkKey(link.entryId);
    const send = () => this.fplRequest(path, { key, ...body });
    try {
      try {
        return await send();
      } catch (error) {
        if (error.code !== "link_invalid") throw error;
        // The server refuses before anything reaches FPL, so asking again is
        // safe. It covers a login renewed by another request at that moment.
        await new Promise((resolve) => setTimeout(resolve, 1500));
        return await send();
      }
    } catch (error) {
      // A reconnect may have replaced the key in the meantime
      if (
        error.code === "link_invalid" &&
        this.getFplLinkKey(link.entryId) === key
      ) {
        localStorage.removeItem("fpl_link_" + link.entryId);
        if (link === this.fplLink) {
          this.fplLink = { entryId: link.entryId, notice: error.message };
          this.renderFplLink();
        }
      }
      throw error;
    }
  }

  toBase64Url(bytes) {
    return btoa(String.fromCharCode(...bytes))
      .replace(/\+/g, "-")
      .replace(/\//g, "_")
      .replace(/=+$/, "");
  }

  // Reused until a connect succeeds, otherwise reopening the panel would
  // invalidate a code the user is about to paste
  getFplVerifier() {
    let verifier = localStorage.getItem("fpl_pkce");
    if (!verifier) {
      verifier = this.toBase64Url(crypto.getRandomValues(new Uint8Array(48)));
      localStorage.setItem("fpl_pkce", verifier);
    }
    return verifier;
  }

  async buildFplAuthorizeUrl() {
    const { authorize_url, client_id, redirect_uri, scope } =
      this.fplLinkConfig;
    const digest = await crypto.subtle.digest(
      "SHA-256",
      new TextEncoder().encode(this.getFplVerifier())
    );
    const params = new URLSearchParams({
      client_id,
      redirect_uri,
      response_type: "code",
      scope,
      code_challenge: this.toBase64Url(new Uint8Array(digest)),
      code_challenge_method: "S256",
      response_mode: "fragment",
    });
    return authorize_url + "?" + params.toString().replace(/\+/g, "%20");
  }

  async openFplConnect() {
    const link = this.fplLink;
    this.updateFplLink({ open: true, error: "", notice: "", authorizeUrl: "" });
    try {
      link.authorizeUrl = await this.buildFplAuthorizeUrl();
    } catch (error) {
      console.error("Building the FPL login link failed:", error);
      link.error = "Could not prepare the FPL login. It needs HTTPS.";
    }
    if (link === this.fplLink) this.renderFplLink();
  }

  async pasteFplCode() {
    const link = this.fplLink;
    let text = "";
    try {
      text = (await navigator.clipboard.readText()).trim();
    } catch {}
    if (link !== this.fplLink || link.busy) return;
    if (!text) {
      document.getElementById("fplLinkInput")?.focus();
      return;
    }
    // Clipboards hold unrelated private things (passwords included); only
    // an FPL address is sent without the user seeing it in the input first
    if (!/code=|premierleague\.com/.test(text)) {
      this.updateFplLink({
        error: "That is not the FPL address. Copy it again in step 2.",
      });
      return;
    }
    link.input = text;
    this.submitFplCode(text);
  }

  async submitFplCode(value) {
    const link = this.fplLink;
    const url = (value || "").trim();
    if (link.busy) return;
    if (!url) {
      document.getElementById("fplLinkInput")?.focus();
      return;
    }
    if (url === this._lastFplCode) {
      this.updateFplLink({
        error: "You already tried that address. Get a new code in step 2.",
      });
      return;
    }

    this._lastFplCode = url;
    this.updateFplLink({ busy: true, error: "" });
    try {
      const data = await this.fplRequest("connect", {
        url,
        verifier: this.getFplVerifier(),
        league_id: this.leagueId,
        entry_id: link.entryId,
      });
      localStorage.setItem("fpl_link_" + data.entry_id, data.key);
      localStorage.removeItem("fpl_pkce");
      Object.assign(link, { open: false, input: "" });
    } catch (error) {
      link.error = error.message;
      // The code may still be good when the failure was not about the code
      if (!["bad_code", "bad_request", "no_entry"].includes(error.code)) {
        this._lastFplCode = null;
      }
    }
    link.busy = false;
    this.syncFplLink();
  }

  async disconnectFpl() {
    const { entryId } = this.fplLink;
    const key = this.getFplLinkKey(entryId);
    localStorage.removeItem("fpl_link_" + entryId);
    this.fplLink = { entryId };
    this.renderFplLink();
    if (!key) return;
    try {
      await this.fplRequest("disconnect", { key });
    } catch (error) {
      console.error("FPL disconnect failed:", error);
      this.showError(
        "Disconnected on this device, but the server copy may remain."
      );
    }
  }

  renderFplLink() {
    const viewCard = document.getElementById("fplViewCard");
    const linkCard = document.getElementById("fplLinkCard");
    if (!viewCard || !linkCard) return;

    const link = this.fplLink;
    const view = this.getLiveView();
    const needsAccount = view === "pick" || view === "waivers";
    const connected = !!link.entryId && !!this.getFplLinkKey(link.entryId);
    const showView = needsAccount && connected;

    document
      .getElementById("liveSubTabs")
      .classList.toggle("hidden", !this.isHomeLeague);
    document.querySelectorAll(".live-sub-tabs .sub-tab").forEach((tab) => {
      const { subtab } = tab.dataset;
      tab.classList.toggle("active", subtab === view);
      tab.classList.toggle(
        "hidden",
        !link.entryId && ["pick", "waivers"].includes(subtab)
      );
    });
    document.getElementById("liveCard").classList.toggle("hidden", view !== "live");
    viewCard.classList.toggle("hidden", !showView);
    linkCard.classList.toggle("hidden", !needsAccount);
    this.toggleScoutTeam(view === "scout");

    const restoreFocus = this.captureFplFocus();
    viewCard.innerHTML = !showView
      ? ""
      : view === "pick"
        ? this.renderFplPick(link)
        : this.renderFplWaivers(link);
    const pickerSearch = document.getElementById("fplPickerSearch");
    if (pickerSearch) {
      pickerSearch.value = link.picker.query;
      this.renderFplPickerResults();
    }

    if (!needsAccount) {
      linkCard.innerHTML = "";
    } else if (connected) {
      linkCard.innerHTML = this.renderFplAccount(link);
    } else if (link.open) {
      linkCard.innerHTML = this.renderFplConnectPanel(link);
      // Set as properties: escapeHtml does not cover attribute quotes
      document.getElementById("fplLinkInput").value = link.input || "";
      if (link.authorizeUrl && !link.busy) {
        document.getElementById("fplLinkAuthorize").href = link.authorizeUrl;
      }
    } else {
      linkCard.innerHTML = `
        <div class="fpl-link-header">
          <h3>FPL account</h3>
          <button class="btn btn-primary" type="button" data-fpl-action="open">Connect FPL</button>
        </div>
        ${
          link.notice
            ? `<p class="fpl-link-notice" role="status">${this.escapeHtml(link.notice)}</p>`
            : ""
        }
      `;
    }

    if (link.saving) {
      document
        .querySelectorAll("#fplSection button, #fplSection input, #fplSection select")
        .forEach((el) => (el.disabled = true));
    }
    restoreFocus();
  }

  // Re-rendering replaces the focused element; put focus on its successor
  captureFplFocus() {
    const el = document.activeElement;
    if (!el?.closest("#fplSection")) return () => {};
    const { fplAction, id, pos } = el.dataset;
    const selector = el.id
      ? "#" + el.id
      : `[data-fpl-action="${fplAction}"]` +
        (id ? `[data-id="${id}"]` : "") +
        (pos ? `[data-pos="${pos}"]` : "");
    return () =>
      document
        .querySelector("#fplSection " + selector)
        ?.focus({ preventScroll: true });
  }

  renderFplConnectPanel(link) {
    const disabled = link.busy ? "disabled" : "";
    const canPaste = !!navigator.clipboard?.readText;
    // Installed PWAs open the FPL page in an in-app browser, and each
    // platform hands out the address differently
    const ua = navigator.userAgent;
    const copyHint = /iPhone|iPad|iPod/.test(ua)
      ? " It opens inside the app: tap Share, then Copy."
      : /Android/.test(ua)
        ? " It opens inside the app: open it in your browser from the menu, then copy the address."
        : "";
    return `
      <div class="fpl-link-header">
        <h3>Connect FPL</h3>
        <button class="btn fpl-link-secondary" type="button" data-fpl-action="close" ${disabled}>Cancel</button>
      </div>
      <ol class="fpl-link-steps">
        <li>
          <h4>Log in on FPL</h4>
          <p>Open FPL Draft and log in there as usual. Already logged in? Go straight to step 2.</p>
          <a class="btn fpl-link-secondary" href="https://draft.premierleague.com/" target="_blank" rel="noopener" ${
            link.busy ? 'aria-disabled="true"' : ""
          }>Open FPL Draft</a>
        </li>
        <li>
          <h4>Get your code</h4>
          <p>You're logged in, so FPL goes straight to FPL Draft with a code in the address. Copy the whole address.${copyHint}</p>
          <a class="btn btn-primary" id="fplLinkAuthorize" role="link" target="_blank" rel="noopener" ${
            link.authorizeUrl && !link.busy ? "" : 'aria-disabled="true"'
          }>Get your code</a>
        </li>
        <li>
          <h4>Paste it here</h4>
          <p>Come back and paste it. Be quick: the address only works for about a minute.</p>
          <form class="fpl-link-form">
            ${
              canPaste
                ? `<button class="btn btn-primary" type="button" data-fpl-action="paste" ${disabled}>Paste</button>`
                : ""
            }
            <input type="text" id="fplLinkInput" aria-label="FPL address with the code" inputmode="url" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="https://draft.premierleague.com/#code=..." ${disabled} />
            <button class="btn fpl-link-secondary" id="fplLinkSubmit" type="submit" ${disabled}>${
              link.busy ? "Connecting..." : "Connect"
            }</button>
          </form>
          ${
            link.error
              ? `<p class="fpl-link-error" role="alert">${this.escapeHtml(link.error)}</p>`
              : ""
          }
        </li>
      </ol>
    `;
  }

  renderFplAccount(link) {
    const entry = this.standingsData?.find((e) => e.entry_id === link.entryId);
    const status = [entry?.entry_name, this.formatFplLinkStatus(link.status)]
      .filter(Boolean)
      .join(" · ");
    return `
      <div class="fpl-link-header">
        <div class="fpl-link-account">
          <h3>FPL account · <span class="fpl-link-status">Connected</span></h3>
          <p>${this.escapeHtml(status)}</p>
        </div>
        ${
          link.confirming
            ? ""
            : '<button class="btn fpl-link-secondary" type="button" data-fpl-action="ask-disconnect">Disconnect</button>'
        }
      </div>
      ${
        link.confirming
          ? `
        <div class="fpl-link-confirm">
          <span>Disconnect this team?</span>
          <button class="btn fpl-link-secondary" type="button" data-fpl-action="cancel-disconnect">Cancel</button>
          <button class="btn fpl-link-danger" type="button" data-fpl-action="disconnect">Disconnect</button>
        </div>`
          : ""
      }
    `;
  }

  formatFplLinkStatus(status) {
    if (!status) return "";
    const minutes = Math.floor(Number(status.expires_in_s) / 60);
    const refreshes = Number(status.refresh_count);
    const parts = [];
    if (Number.isFinite(minutes)) {
      parts.push(
        minutes > 0 ? `Token valid for ${minutes} min` : "Token about to expire"
      );
    }
    if (refreshes > 0) parts.push(`refreshed ${refreshes}×`);
    return parts.join(" · ");
  }

  // Same format as the deadlines on the Games tab
  formatFplTime(isoString) {
    return new Date(isoString).toLocaleDateString("en-US", {
      weekday: "short",
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    });
  }

  renderFplLoading(text) {
    return `
      <div class="loading-stats">
        <div class="spinner-small"></div>
        <p>${text}</p>
      </div>`;
  }

  renderFplError(message, retryAction) {
    return `
      <div class="fpl-link-retry">
        <p class="fpl-link-error" role="alert">${this.escapeHtml(message)}</p>
        <button class="btn fpl-link-secondary" type="button" data-fpl-action="${retryAction}">Try again</button>
      </div>`;
  }

  // Unsaved-changes bar, or the outcome of the last save
  renderFplBar({ view, dirty, resetLabel }) {
    const link = this.fplLink;
    const message = link.message?.view === view ? link.message : null;
    if (!dirty && !message) return "";
    const messageHtml = message
      ? `<p class="${
          message.error ? "fpl-link-error" : "fpl-link-success"
        }" role="${message.error ? "alert" : "status"}">${this.escapeHtml(message.text)}</p>`
      : "";
    return `
      <div class="fpl-bar">
        ${messageHtml}
        ${
          dirty
            ? `
          <div class="fpl-bar-row">
            <span>Not saved on FPL yet</span>
            <button class="btn fpl-link-secondary" type="button" data-fpl-action="reset-${view}">${resetLabel}</button>
            <button class="btn btn-primary" type="button" data-fpl-action="save-${view}">${
              link.saving ? "Saving..." : "Save on FPL"
            }</button>
          </div>`
            : ""
        }
      </div>`;
  }

  renderFplJersey(player, small = false) {
    // Goes into an attribute, so accept nothing but a plain short name
    const team = /^[A-Z]{3}$/.test(player.team_short) ? player.team_short : "";
    const path = this.getJerseyPath(
      team,
      player.pos === "GKP" ? "GK" : player.pos
    );
    const fallback = this.renderFallbackJersey();
    const jersey = path
      ? `<img src="${path}" alt="" class="jersey-img" onerror="this.style.display='none';this.nextElementSibling.style.display='block';" /><span class="jersey-fallback" style="display:none;">${fallback}</span>`
      : fallback;
    return this.renderPlayerPhoto(player.code, jersey, small);
  }

  renderFplPlayer(player) {
    const posClass = { GKP: "gk", DEF: "def", MID: "mid", FWD: "fwd" }[
      player.pos
    ];
    return `
      <span class="fpl-player">
        <span class="fpl-player-jersey">${this.renderFplJersey(player, true)}</span>
        <span class="fpl-player-name">${this.escapeHtml(player.web_name)}</span>
        <span class="player-pos pos-${posClass}">${this.escapeHtml(player.pos)}</span>
        <span class="fpl-player-team">${this.escapeHtml(player.team_short)}</span>
      </span>`;
  }

  // ================== PICK TEAM ==================
  // link.lineup is the edited order of element ids: 0-10 the XI, 11 the bench
  // goalkeeper, 12-14 the outfield bench in substitution order.

  async loadFplTeam() {
    const link = this.fplLink;
    const seq = (link.teamSeq = (link.teamSeq ?? 0) + 1);
    this.updateFplLink({ teamLoading: true, teamError: "" });
    try {
      const team = await this.fplTeamRequest("team");
      if (link !== this.fplLink || seq !== link.teamSeq) return;
      // Edits made while this was loading win; saving reports a stale squad
      if (this.isFplLineupDirty()) link.status = team.link;
      else this.applyFplTeam(team);
    } catch (error) {
      if (link !== this.fplLink || seq !== link.teamSeq) return;
      link.teamError = error.message;
    }
    this.updateFplLink({ teamLoading: false });
  }

  applyFplTeam(team) {
    const link = this.fplLink;
    link.team = team;
    link.status = team.link ?? link.status;
    link.lineup = this.getFplSavedLineup(team);
    if (!link.lineup.includes(link.selected)) link.selected = null;
  }

  getFplSavedLineup(team) {
    return [...team.picks]
      .sort((a, b) => a.position - b.position)
      .map((p) => p.element);
  }

  // Order inside the XI means nothing, order on the bench does
  isFplLineupDirty() {
    const { team, lineup } = this.fplLink;
    if (!team || !lineup) return false;
    const saved = this.getFplSavedLineup(team);
    const savedXi = new Set(saved.slice(0, 11));
    return (
      lineup.slice(0, 11).some((id) => !savedXi.has(id)) ||
      lineup.slice(11).some((id, i) => id !== saved[11 + i])
    );
  }

  isFplFormationLegal(players) {
    const count = (pos) => players.filter((p) => p.pos === pos).length;
    const between = (pos, min, max) => count(pos) >= min && count(pos) <= max;
    return (
      players.length === 11 &&
      between("GKP", 1, 1) &&
      between("DEF", 3, 5) &&
      between("MID", 2, 5) &&
      between("FWD", 1, 3)
    );
  }

  swapFplLineup(lineup, idA, idB) {
    return lineup.map((id) => (id === idA ? idB : id === idB ? idA : id));
  }

  getFplSwapTargets(selectedId) {
    const { team, lineup } = this.fplLink;
    const byId = new Map(team.picks.map((p) => [p.element, p]));
    const from = lineup.indexOf(selectedId);
    return new Set(
      lineup.filter((id, to) => {
        if (to === from || (from < 11 && to < 11)) return false;
        // Two bench players: only the outfield order can change
        if (from >= 11 && to >= 11) return from > 11 && to > 11;
        const xi = this.swapFplLineup(lineup, selectedId, id).slice(0, 11);
        return this.isFplFormationLegal(xi.map((i) => byId.get(i)));
      })
    );
  }

  tapFplPlayer(id) {
    const link = this.fplLink;
    link.message = null;
    if (link.selected === id) {
      link.selected = null;
    } else if (link.selected && this.getFplSwapTargets(link.selected).has(id)) {
      link.lineup = this.swapFplLineup(link.lineup, link.selected, id);
      link.selected = null;
    } else {
      link.selected = id;
    }
    this.renderFplLink();
  }

  openPickPlayerCard(id, openerEl) {
    const pick = this.fplLink.team?.picks.find((p) => p.element === id);
    if (!pick) return;
    this.openPlayerCard({
      player: {
        ...pick,
        id,
        position: pick.pos === "GKP" ? "GK" : pick.pos,
        team: pick.team_short,
        status: "a",
      },
      opener: `[data-fpl-action="tap-player"][data-id="${id}"]`,
      openerEl,
    });
  }

  resetFplLineup() {
    const link = this.fplLink;
    this.updateFplLink({
      lineup: this.getFplSavedLineup(link.team),
      selected: null,
      message: null,
    });
  }

  async saveFplLineup() {
    const link = this.fplLink;
    if (link.saving) return;
    this.updateFplLink({ saving: true, selected: null, message: null });
    let stale = false;
    try {
      const team = await this.fplTeamRequest("team/save", {
        starting: link.lineup.slice(0, 11),
        bench: link.lineup.slice(11),
      });
      if (link !== this.fplLink) return;
      this.applyFplTeam(team);
      link.message = { view: "pick", text: "Saved on FPL" };
    } catch (error) {
      if (link !== this.fplLink) return;
      link.message = { view: "pick", text: error.message, error: true };
      stale = error.code === "stale_team";
    }
    if (stale) Object.assign(link, { team: null, lineup: null });
    this.updateFplLink({ saving: false });
    if (stale) this.loadFplTeam();
  }

  renderFplPick(link) {
    const { team, lineup } = link;
    const bar = this.renderFplBar({
      view: "pick",
      dirty: this.isFplLineupDirty(),
      resetLabel: "Reset",
    });
    const error = link.teamError
      ? this.renderFplError(link.teamError, "reload-team")
      : "";
    if (!team) {
      return (error || this.renderFplLoading("Loading your team...")) + bar;
    }

    const header = `
      <div class="fpl-view-header">
        <h3>${team.event ? `Gameweek ${Number(team.event)}` : "Next gameweek"}</h3>
        ${team.deadline ? `<p>Deadline ${this.formatFplTime(team.deadline)}</p>` : ""}
      </div>`;
    if (!team.picks.length) {
      return `${header}${error}<p class="empty-state">No squad on FPL yet</p>`;
    }

    const byId = new Map(team.picks.map((p) => [p.element, p]));
    const players = lineup.map((id) => byId.get(id));
    const targets = link.selected ? this.getFplSwapTargets(link.selected) : null;
    const row = (pos) => players.slice(0, 11).filter((p) => p.pos === pos);
    const formation = ["DEF", "MID", "FWD"]
      .map((pos) => row(pos).length)
      .join("-");
    const card = (p) => {
      const isSelected = p.element === link.selected;
      const state = isSelected
        ? "is-selected"
        : targets
          ? targets.has(p.element)
            ? "is-target"
            : "is-dimmed"
          : "";
      return `
        <button class="player-card fpl-pick-card ${state}" type="button" data-fpl-action="tap-player" data-id="${Number(p.element)}" aria-pressed="${isSelected}">
          <span class="jersey">${this.renderFplJersey(p)}</span>
          <span class="player-name-tag">${this.escapeHtml(p.web_name)}</span>
          ${
            p.ep_next != null
              ? `<span class="fpl-pick-ep">${Number(p.ep_next).toFixed(1)}<small>xP</small></span>`
              : ""
          }
          <span class="player-points-tag fixture-display">${this.escapeHtml(p.opponent_label ?? p.team_short)}</span>
        </button>`;
    };
    const starters = players.slice(0, 11);
    const xiEp = starters.every((p) => p.ep_next != null)
      ? starters.reduce((total, p) => total + Number(p.ep_next), 0)
      : null;
    const detailsBy = window.matchMedia?.("(pointer: coarse)").matches
      ? "Hold"
      : "Right click";
    const hint = !targets
      ? `Tap a player to start a swap. ${detailsBy} for details.`
      : targets.size
        ? "Tap a highlighted player to swap"
        : "No legal swap for this player";

    return `
      ${header}
      ${error}
      <div class="pitch-container">
        <div class="pitch">
          <div class="pitch-score-badge fpl-formation-badge">${
            xiEp != null
              ? `<span class="pitch-points">${xiEp.toFixed(1)}<small>xP</small></span><span class="pitch-formation">${formation}</span>`
              : formation
          }</div>
          ${["GKP", "DEF", "MID", "FWD"]
            .map(
              (pos) =>
                `<div class="pitch-row ${pos === "GKP" ? "gk" : pos.toLowerCase()}">${row(pos).map(card).join("")}</div>`
            )
            .join("")}
        </div>
        <div class="bench-section">
          <div class="bench-title">Bench</div>
          <div class="bench-players">
            ${players
              .slice(11)
              .map(
                (p, i) =>
                  `<div class="fpl-bench-slot"><span>${i || "GK"}</span>${card(p)}</div>`
              )
              .join("")}
          </div>
        </div>
        <p class="fpl-hint">${hint}</p>
      </div>
      ${bar}
    `;
  }

  // ================== WAIVERS ==================
  // link.claims is the edited claims list; link.tx.claims is what FPL has.

  async loadFplTransactions() {
    const link = this.fplLink;
    const seq = (link.txSeq = (link.txSeq ?? 0) + 1);
    this.updateFplLink({ txLoading: true, txError: "" });
    try {
      const tx = await this.fplTeamRequest("transactions");
      if (link !== this.fplLink || seq !== link.txSeq) return;
      link.status = tx.link ?? link.status;
      if (!this.areFplClaimsDirty()) {
        Object.assign(link, { tx, claims: tx.claims });
      }
    } catch (error) {
      if (link !== this.fplLink || seq !== link.txSeq) return;
      link.txError = error.message;
    }
    this.updateFplLink({ txLoading: false });
  }

  areFplClaimsDirty() {
    const { tx, claims } = this.fplLink;
    if (!tx || !claims) return false;
    return (
      claims.length !== tx.claims.length ||
      claims.some(
        (c, i) =>
          c.element_in !== tx.claims[i].element_in ||
          c.element_out !== tx.claims[i].element_out
      )
    );
  }

  moveFplClaim(index, step) {
    const claims = [...this.fplLink.claims];
    const [claim] = claims.splice(index, 1);
    claims.splice(index + step, 0, claim);
    this.updateFplLink({ claims, message: null });
  }

  removeFplClaim(index) {
    const claims = this.fplLink.claims.filter((_, i) => i !== index);
    this.updateFplLink({ claims, message: null });
  }

  resetFplClaims() {
    this.updateFplLink({ claims: this.fplLink.tx.claims, message: null });
  }

  async saveFplClaims() {
    const link = this.fplLink;
    if (link.saving) return;
    this.updateFplLink({ saving: true, message: null });
    let reload = true;
    try {
      const { claims } = await this.fplTeamRequest("waivers/save", {
        claims: link.claims.map(({ element_in, element_out }) => ({
          element_in,
          element_out,
        })),
      });
      if (link !== this.fplLink) return;
      link.tx = { ...link.tx, claims };
      link.claims = claims;
      link.message = { view: "waivers", text: "Saved on FPL" };
    } catch (error) {
      if (link !== this.fplLink) return;
      link.message = { view: "waivers", text: error.message, error: true };
      // Waivers just closed: the edited list cannot be saved any more
      reload = error.code === "wrong_mode";
      if (reload) link.claims = link.tx.claims;
    }
    this.updateFplLink({ saving: false });
    if (reload) this.loadFplTransactions();
  }

  renderFplWaivers(link) {
    const { tx } = link;
    if (tx && link.picker) return this.renderFplPicker(link);

    const mode = tx?.mode;
    const bar = this.renderFplBar({
      view: "waivers",
      dirty: this.areFplClaimsDirty(),
      resetLabel: "Undo",
    });
    const error = link.txError
      ? this.renderFplError(link.txError, "reload-waivers")
      : "";
    if (!tx) {
      return (error || this.renderFplLoading("Loading transactions...")) + bar;
    }

    const gw = tx.event ? ` · GW${Number(tx.event)}` : "";
    if (mode === "waivers") {
      return `
        <div class="fpl-view-header">
          <h3>Waivers${gw}</h3>
          ${tx.waivers_time ? `<p>Processed ${this.formatFplTime(tx.waivers_time)}</p>` : ""}
        </div>
        ${error}
        <div class="fpl-view-body">
          <h4>Waiver order</h4>
          <ol class="fpl-order">
            ${tx.waiver_order
              .map(
                (o) =>
                  `<li class="${o.me ? "is-me" : ""}">${Number(o.waiver_pick)}. ${this.escapeHtml(o.entry_name)}</li>`
              )
              .join("")}
          </ol>
          <div class="fpl-view-row">
            <h4>Your claims</h4>
            <button class="btn btn-primary" type="button" data-fpl-action="picker-open">New claim</button>
          </div>
          ${this.renderFplClaims(link.claims, true)}
          ${this.renderFplProcessed(tx.processed)}
        </div>
        ${bar}
      `;
    }
    if (mode === "free_agency") {
      return `
        <div class="fpl-view-header">
          <h3>Free agency${gw}</h3>
          <p>Signings are instant until the deadline${
            tx.deadline ? ` ${this.formatFplTime(tx.deadline)}` : ""
          }</p>
        </div>
        ${error}
        <div class="fpl-view-body">
          <button class="btn btn-primary fpl-wide-btn" type="button" data-fpl-action="picker-open">Sign a free agent</button>
          ${
            tx.claims.length
              ? `<h4>Your claims</h4>${this.renderFplClaims(tx.claims, false)}`
              : ""
          }
          ${this.renderFplProcessed(tx.processed)}
        </div>
        ${bar}
      `;
    }
    return `
      <div class="fpl-view-header"><h3>Waivers${gw}</h3></div>
      ${error}
      <p class="empty-state">Transfers are closed right now</p>
      ${bar}
    `;
  }

  renderFplClaims(claims, editable) {
    if (!claims.length) return '<p class="empty-state">No claims yet.</p>';
    const button = (action, index, label, icon, disabled) =>
      `<button class="fpl-icon-btn" type="button" data-fpl-action="${action}" data-id="${index}" aria-label="${label}" ${disabled ? "disabled" : ""}>${icon}</button>`;
    return `
      <ol class="fpl-claims">
        ${claims
          .map(
            (c, i) => `
          <li>
            <span class="fpl-claim-priority">${i + 1}</span>
            <div class="fpl-claim-players">
              <div><span class="fpl-claim-in" aria-label="In">+</span>${this.renderFplPlayer(c.player_in)}</div>
              <div><span class="fpl-claim-out" aria-label="Out">→</span>${this.renderFplPlayer(c.player_out)}</div>
            </div>
            ${
              editable
                ? `<div class="fpl-claim-actions">
              ${button("claim-up", i, "Move up", "↑", i === 0)}
              ${button("claim-down", i, "Move down", "↓", i === claims.length - 1)}
              ${button("claim-remove", i, "Remove", "×", false)}
            </div>`
                : ""
            }
          </li>`
          )
          .join("")}
      </ol>`;
  }

  renderFplProcessed(processed) {
    if (!processed?.length) return "";
    return `
      <h4>This week's waivers</h4>
      <ol class="fpl-claims">
        ${processed
          .map(
            (c) => `
          <li>
            <div class="fpl-claim-players">
              <div><span class="fpl-claim-in" aria-label="In">+</span>${this.renderFplPlayer(c.player_in)}</div>
              <div><span class="fpl-claim-out" aria-label="Out">→</span>${this.renderFplPlayer(c.player_out)}</div>
            </div>
            <span class="fpl-claim-result ${c.accepted ? "is-accepted" : ""}">${
              c.accepted ? "Accepted" : "Not accepted"
            }</span>
          </li>`
          )
          .join("")}
      </ol>`;
  }

  // ---- Free agent picker: player in -> player out -> (free agency) confirm

  openFplPicker() {
    this.updateFplLink({
      message: null,
      picker: { pos: "ALL", sort: "form", query: "", shown: 30 },
    });
    this.scrollToFplView();
    if (!this.fplLink.freeAgents && !this.fplLink.faLoading) {
      this.loadFplFreeAgents();
    }
  }

  closeFplPicker() {
    this.updateFplLink({ picker: null });
    this.scrollToFplView();
  }

  backFplPicker() {
    const { picker } = this.fplLink;
    picker.error = "";
    if (picker.playerOut) {
      picker.playerOut = null;
      this.renderFplLink();
    } else {
      picker.playerIn = null;
      this.renderFplLink();
      window.scrollTo(0, picker.scrollY);
    }
  }

  filterFplPicker(changes) {
    Object.assign(this.fplLink.picker, changes, { shown: 30 });
    this.renderFplLink();
  }

  // Steps differ a lot in height; keep the top of the new one in sight
  scrollToFplView() {
    const card = document.getElementById("fplViewCard");
    if (card.getBoundingClientRect().top < 0) card.scrollIntoView();
  }

  async loadFplFreeAgents() {
    const link = this.fplLink;
    this.updateFplLink({ faLoading: true, faError: "" });
    try {
      const { players } = await this.fplRequest(
        "free-agents/" + encodeURIComponent(this.leagueId)
      );
      link.freeAgents = players;
    } catch (error) {
      link.faError = error.message;
    }
    link.faLoading = false;
    if (link === this.fplLink) this.renderFplLink();
  }

  pickFplPlayerIn(id) {
    const { picker, freeAgents } = this.fplLink;
    picker.scrollY = window.scrollY;
    picker.error = "";
    picker.playerIn = freeAgents.find((p) => p.element === id);
    this.renderFplLink();
    this.scrollToFplView();
  }

  pickFplPlayerOut(id) {
    const { picker, tx, claims } = this.fplLink;
    const playerOut = tx.squad.find((p) => p.element === id);
    if (tx.mode === "free_agency") {
      picker.playerOut = playerOut;
      this.renderFplLink();
      return;
    }
    const claim = {
      element_in: picker.playerIn.element,
      element_out: playerOut.element,
      player_in: picker.playerIn,
      player_out: playerOut,
    };
    this.updateFplLink({ claims: [...claims, claim], picker: null });
    this.scrollToFplView();
  }

  async signFplFreeAgent() {
    const link = this.fplLink;
    const { picker } = link;
    if (link.saving) return;
    picker.error = "";
    this.updateFplLink({ saving: true });
    let changed = true;
    try {
      const { squad } = await this.fplTeamRequest("free-agent", {
        element_in: picker.playerIn.element,
        element_out: picker.playerOut.element,
      });
      if (link !== this.fplLink) return;
      link.tx = { ...link.tx, squad };
      link.picker = null;
      link.message = {
        view: "waivers",
        text: `Signed ${picker.playerIn.web_name} for ${picker.playerOut.web_name}`,
      };
    } catch (error) {
      if (link !== this.fplLink) return;
      changed = false;
      if (error.code === "wrong_mode") {
        link.picker = null;
        link.message = { view: "waivers", text: error.message, error: true };
      } else {
        picker.error = error.message;
      }
      if (error.code === "not_available") {
        Object.assign(picker, { playerIn: null, playerOut: null });
        link.freeAgents = null;
      }
    }
    if (changed) {
      // The signing changed the squad, so lineup edits no longer apply.
      // The free agents list is refetched when the picker opens again.
      Object.assign(link, { freeAgents: null, team: null, lineup: null });
      // Player Data and Transfers show ownership too
      this.playerDataCache = {};
      this.transfersData = null;
      this.transfersDataLoaded = false;
    }
    this.updateFplLink({ saving: false });
    this.scrollToFplView();
    if (!link.picker) this.loadFplTransactions();
    else if (!link.freeAgents) this.loadFplFreeAgents();
    if (changed) this.loadFplTeam();
  }

  renderFplPicker(link) {
    const { picker, tx } = link;
    const isSigning = tx.mode === "free_agency";
    const error = picker.error
      ? `<p class="fpl-link-error" role="alert">${this.escapeHtml(picker.error)}</p>`
      : "";
    const header = (title) => `
      <div class="fpl-link-header">
        <h3>${title}</h3>
        <button class="btn fpl-link-secondary" type="button" data-fpl-action="picker-close">Cancel</button>
      </div>`;
    const back =
      '<button class="btn fpl-link-secondary" type="button" data-fpl-action="picker-back">Back</button>';

    if (picker.playerOut) {
      return `
        ${header("Sign a free agent")}
        <div class="fpl-view-body">
          <p class="fpl-confirm-text">Sign <strong>${this.escapeHtml(picker.playerIn.web_name)}</strong> for <strong>${this.escapeHtml(picker.playerOut.web_name)}</strong> now?</p>
          <p class="fpl-hint">This happens on FPL right away and cannot be undone.</p>
          ${error}
          <div class="fpl-confirm-row">
            ${back}
            <button class="btn btn-primary" type="button" data-fpl-action="sign">${
              link.saving ? "Signing..." : "Sign"
            }</button>
          </div>
        </div>`;
    }

    if (picker.playerIn) {
      const { playerIn } = picker;
      const claimed = new Set(
        isSigning
          ? []
          : link.claims
              .filter((c) => c.element_in === playerIn.element)
              .map((c) => c.element_out)
      );
      return `
        ${header("Who goes out?")}
        <div class="fpl-view-body">
          <div class="fpl-view-row">
            <button class="fpl-picked" type="button" data-fpl-action="player-card" data-id="${Number(playerIn.element)}" aria-haspopup="dialog"><span class="fpl-claim-in">+</span>${this.renderFplPlayer(playerIn)}<span class="fpl-picked-more" aria-hidden="true">›</span></button>
            ${back}
          </div>
          ${error}
          <div class="fpl-rows">
            ${tx.squad
              .filter((p) => p.pos === playerIn.pos)
              .map(
                (p) => `
              <button class="fpl-row" type="button" data-fpl-action="pick-out" data-id="${Number(p.element)}" ${
                claimed.has(p.element) ? "disabled" : ""
              }>
                ${this.renderFplPlayer(p)}
                ${claimed.has(p.element) ? "<span>Already claimed</span>" : ""}
              </button>`
              )
              .join("")}
          </div>
        </div>`;
    }

    const option = (value, label) =>
      `<option value="${value}" ${picker.sort === value ? "selected" : ""}>${label}</option>`;
    return `
      ${header(isSigning ? "Sign a free agent" : "New claim")}
      <div class="fpl-view-body">
        ${error}
        <div class="fpl-chips">
          ${["ALL", "GKP", "DEF", "MID", "FWD"]
            .map(
              (pos) =>
                `<button class="filter-chip ${picker.pos === pos ? "active" : ""}" type="button" data-fpl-action="picker-pos" data-pos="${pos}" aria-pressed="${picker.pos === pos}">${pos === "ALL" ? "All" : pos}</button>`
            )
            .join("")}
        </div>
        <div class="fpl-picker-tools">
          <input type="search" id="fplPickerSearch" aria-label="Search players" placeholder="Search players" autocomplete="off" autocapitalize="off" spellcheck="false" />
          <select class="sort-select" id="fplPickerSort" aria-label="Sort by">
            ${option("form", "Form")}
            ${option("total_points", "Total points")}
            ${option("ep_next", "Expected")}
          </select>
        </div>
        <div id="fplPickerResults"></div>
      </div>`;
  }

  normalizeName(text) {
    // Letters that NFD does not split into base + accent
    const special = { ø: "o", ł: "l", đ: "d", ð: "d", ß: "ss", æ: "ae", ı: "i" };
    return (text || "")
      .toLowerCase()
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/[øłđðßæı]/g, (c) => special[c]);
  }

  getFplNews({ status, news, chance }) {
    if (news || status === "a") return news || "";
    const statusText = {
      d: "Doubtful",
      i: "Injured",
      s: "Suspended",
      n: "Not available",
    };
    return [
      statusText[status] || "Unavailable",
      chance != null ? `${Number(chance)}%` : "",
    ]
      .join(" ")
      .trim();
  }

  // Rendered apart from the search box so typing never loses focus
  renderFplPickerResults() {
    const container = document.getElementById("fplPickerResults");
    if (!container) return;
    const { picker, freeAgents, faError } = this.fplLink;

    if (!freeAgents) {
      container.innerHTML = faError
        ? this.renderFplError(faError, "picker-reload")
        : this.renderFplLoading("Loading free agents...");
      return;
    }

    const query = this.normalizeName(picker.query.trim());
    const players = freeAgents
      .filter(
        (p) =>
          (picker.pos === "ALL" || p.pos === picker.pos) &&
          (!query ||
            this.normalizeName(`${p.web_name} ${p.full_name}`).includes(query))
      )
      .sort((a, b) => b[picker.sort] - a[picker.sort]);
    if (!players.length) {
      container.innerHTML = '<p class="empty-state">No players found</p>';
      return;
    }

    const columns = [
      ["form", "Form", 1],
      ["total_points", "Pts", 0],
      ["ep_next", "xP", 1],
    ];
    const stat = (key, content) =>
      `<span class="fpl-stat ${picker.sort === key ? "is-sorted" : ""}">${content}</span>`;
    container.innerHTML = `
      <div class="fpl-stats-head">${columns
        .map(([key, label]) => stat(key, label))
        .join("")}</div>
      <div class="fpl-rows">
        ${players
          .slice(0, picker.shown)
          .map(
            (p) => `
          <button class="fpl-row" type="button" data-fpl-action="player-card" data-id="${Number(p.element)}" aria-haspopup="dialog">
            <span class="fpl-row-main">
              ${this.renderFplPlayer(p)}
              ${
                p.status !== "a"
                  ? `<span class="fpl-news"><span class="injury-flag">⚠️</span> ${this.escapeHtml(
                      this.getFplNews(p)
                    )}</span>`
                  : ""
              }
            </span>
            ${columns
              .map(([key, , digits]) =>
                stat(key, (Number(p[key]) || 0).toFixed(digits))
              )
              .join("")}
          </button>`
          )
          .join("")}
      </div>
      ${
        players.length > picker.shown
          ? '<button class="btn fpl-link-secondary fpl-wide-btn" type="button" data-fpl-action="picker-more">Show more</button>'
          : ""
      }`;
  }

  // ---- Player card: opened from the picker, shown in the player modal

  openPickerPlayerCard(id, openerEl) {
    const link = this.fplLink;
    const { picker, freeAgents } = link;
    const canChoose = !picker.playerIn;
    const row = canChoose
      ? freeAgents.find((p) => p.element === id)
      : picker.playerIn;
    this.openPlayerCard({
      player: {
        ...row,
        id,
        position: row.pos === "GKP" ? "GK" : row.pos,
        team: row.team_short,
        chance_of_playing: row.chance,
      },
      opener: `[data-fpl-action="player-card"][data-id="${id}"]`,
      openerEl,
      choice: canChoose ? { link, picker } : null,
    });
  }

  // `player` uses the field names of the server's card, so the header renders
  // at once. Focus goes back to `openerEl` on close, or to what `opener` (a
  // selector) finds when that element is gone. `choice` is the picker state the
  // Choose button acts on (no button without it).
  openPlayerCard({ player, opener, openerEl = null, choice = null }) {
    const openerView = openerEl?.closest(".subtab-content, .tab-content");
    this.playerCard = { player, opener, openerEl, openerView, choice };
    this.showPlayerModal(
      `
      <div id="playerCardHeader"></div>
      <div id="playerCardDetails" class="player-card-details"></div>
      ${
        choice
          ? `<div class="player-card-footer">
              <button class="btn btn-primary" type="button" data-card-action="choose">Choose ${this.escapeHtml(player.web_name)}</button>
            </div>`
          : ""
      }`,
      true
    );
    this.loadPlayerCard();
  }

  choosePlayerCard() {
    const { choice, player } = this.playerCard;
    this.closePlayerModal();
    // The account or the picker may have been reset behind the open card
    if (choice.link === this.fplLink && choice.picker === choice.link.picker) {
      this.pickFplPlayerIn(player.id);
    }
  }

  async loadPlayerCard() {
    const card = this.playerCard;
    const details = document.getElementById("playerCardDetails");
    this.renderPlayerCardHeader(card.player);
    details.innerHTML = this.renderFplLoading("Loading player...");
    try {
      const data = await this.fetchPlayerCard(card.player);
      if (card !== this.playerCard) return;
      this.renderPlayerCardHeader(data);
      details.innerHTML = this.renderPlayerCardDetails(data);
    } catch (error) {
      if (card !== this.playerCard) return;
      details.innerHTML = `
        <div class="fpl-link-retry">
          <p class="fpl-link-error" role="alert">${this.escapeHtml(error.message)}</p>
          <button class="btn fpl-link-secondary" type="button" data-card-action="retry">Try again</button>
        </div>`;
    }
  }

  // By Draft element id, or by the permanent code for lists that only have
  // the main game's ids
  fetchPlayerCard(player) {
    const cache = this.playerCardCache;
    const id = player.id != null ? `${Number(player.id)}` : `by-code/${Number(player.code)}`;
    const request = async () => {
      const response = await fetch(`/api/player/${id}/card`).catch(() => null);
      const body = await response?.json().catch(() => null);
      if (!response?.ok || !body) {
        throw new Error(body?.error || "Could not load this player");
      }
      return body;
    };
    cache[id] ??= request().catch((error) => {
      delete cache[id];
      throw error;
    });
    return cache[id];
  }

  renderPlayerCardHeader(player) {
    const news = this.getFplNews({
      status: player.status,
      news: player.news,
      chance: player.chance_of_playing,
    });
    const rating = (label, value) => `
      <div>
        <span class="modal-stat-label">${label}</span>
        <span class="modal-stat-value">${
          value == null ? "-" : Number(value).toFixed(1)
        }</span>
      </div>`;
    document.getElementById("playerCardHeader").innerHTML = `
      <div class="modal-player-header">
        <div class="modal-player-jersey">${this.renderFplJersey({
          code: player.code,
          team_short: player.team,
          pos: player.position,
        })}</div>
        <div class="modal-player-info">
          <h3>${this.escapeHtml(player.full_name || player.web_name)}</h3>
          <div class="modal-player-meta">${this.escapeHtml(player.position)} · ${this.escapeHtml(
            player.team_name || player.team
          )}</div>
        </div>
        <div class="player-card-ratings">
          ${rating("Form", player.form)}
          ${rating("xP", player.ep_next)}
        </div>
      </div>
      ${news ? `<div class="modal-player-news">${this.escapeHtml(news)}</div>` : ""}`;
  }

  renderPlayerCardDetails({ position, fixtures, season, recent }) {
    const { per_game: perGame } = season;
    const tile = (label, value, note = "") => `
      <div class="modal-stat-item">
        <span class="modal-stat-label">${label}</span>
        <span class="modal-stat-value">${value}</span>
        ${note ? `<span class="player-card-note">${note}</span>` : ""}
      </div>`;
    const rate = (label, key, digits) =>
      tile(
        label,
        Number(perGame[key]).toFixed(digits),
        `${Number(season[key]).toFixed(digits === 2 ? 2 : 0)} total`
      );
    const row = (tiles) => `<div class="player-card-stats">${tiles.join("")}</div>`;

    const minutes = tile(
      "Minutes",
      Number(season.minutes_per_game),
      `${Number(season.minutes)} total`
    );
    const points = rate("Points", "points", 1);
    const defcon = rate("Defcon", "defcon", 1);
    const xgi = rate("xGI", "xgi", 2);
    const attack = [rate("xG", "xg", 2), rate("xA", "xa", 2), xgi];
    const perGameRows = {
      GK: [[minutes, points, rate("Saves", "saves", 1), rate("xGC", "xgc", 2)]],
      DEF: [[minutes, points, defcon, xgi]],
      MID: [[minutes, points, defcon], attack],
      FWD: [[minutes, points], attack],
    }[position];

    const starts = tile(
      "Starts",
      `${Number(season.starts)} / ${Number(season.team_games)}`
    );
    const cleanSheets = tile("Clean sheets", Number(season.clean_sheets));
    const goalsAndAssists = [
      tile("Goals", Number(season.goals)),
      tile("Assists", Number(season.assists)),
    ];
    const seasonRow = {
      GK: [starts, cleanSheets],
      DEF: [
        starts,
        cleanSheets,
        tile(
          `Defcon ${Number(season.defcon_target)}+`,
          `${Number(season.defcon_hits)} / ${Number(season.appearances)}`
        ),
      ],
      MID: [starts, ...goalsAndAssists],
      FWD: [starts, ...goalsAndAssists],
    }[position];

    const fixtureChips = fixtures.map(
      (f) => `
        <li class="${this.getDifficultyClass(f.difficulty)}">
          <span>GW${Number(f.event)}</span>
          ${this.escapeHtml(f.opponent)} (${f.is_home ? "H" : "A"})
        </li>`
    );
    const matches = recent.map((m) => {
      const played = m.minutes > 0;
      return `
        <li class="${played ? "" : "is-unplayed"}">
          <span>GW${Number(m.event)}</span>
          <span>${this.escapeHtml(m.detail)}</span>
          <span>${played ? `${Number(m.minutes)}'` : "Did not play"}</span>
          <strong>${played ? `${Number(m.points)} ${m.points === 1 ? "pt" : "pts"}` : "-"}</strong>
        </li>`;
    });
    const none = (text) => `<p class="player-card-none">${text}</p>`;

    return `
      <h4>Next fixtures</h4>
      ${
        fixtureChips.length
          ? `<ol class="player-card-fixtures">${fixtureChips.join("")}</ol>`
          : none("No fixtures scheduled")
      }
      <h4>Per game played</h4>
      ${
        season.appearances
          ? perGameRows.map(row).join("")
          : none("Has not played this season")
      }
      <h4>Season</h4>
      ${row(seasonRow)}
      <h4>Last ${matches.length > 1 ? `${matches.length} matches` : "match"}</h4>
      ${
        matches.length
          ? `<ol class="player-card-matches">${matches.join("")}</ol>`
          : none("No matches yet")
      }`;
  }

  // ================== SCOUT TEAM ==================
  // The best XI of free agents per gameweek (server/scout-team.js). Rendered
  // apart from #fplSection because it needs no FPL account.

  setupScoutTeam() {
    const actions = {
      week: (event) => {
        this.scoutTeam.event = event;
        this.renderScoutTeam();
      },
      player: (id, el) => this.openScoutPlayerCard(id, el),
      reload: () => this.loadScoutTeam(),
    };
    document.getElementById("scoutTeamSection").addEventListener("click", (e) => {
      const el = e.target.closest("[data-scout-action]");
      if (el) actions[el.dataset.scoutAction](Number(el.dataset.id), el);
    });
  }

  toggleScoutTeam(show) {
    const section = document.getElementById("scoutTeamSection");
    const wasShown = !section.classList.contains("hidden");
    section.classList.toggle("hidden", !show);
    if (!show) section.innerHTML = "";
    else if (!wasShown) this.renderScoutTeam();
  }

  async loadScoutTeam() {
    const state = this.scoutTeam;
    if (this.getLiveView() !== "scout" || !this.leagueId || state.loading) return;
    // The next team changes as managers sign players
    if (!state.error && Date.now() - state.loadedAt < 60 * 1000) return;

    Object.assign(state, { loading: true, error: "" });
    this.renderScoutTeam();
    try {
      const response = await fetch(
        `/api/league/${encodeURIComponent(this.leagueId)}/scout-team`
      ).catch(() => null);
      const data = await response?.json().catch(() => null);
      if (!response?.ok || !data) {
        throw new Error(data?.error || "Could not load the Scout team");
      }
      Object.assign(state, { data, loadedAt: Date.now() });
    } catch (error) {
      state.error = error.message;
    }
    state.loading = false;
    if (state === this.scoutTeam) this.renderScoutTeam();
  }

  getScoutWeek() {
    const { data, event } = this.scoutTeam;
    const weeks = [data.next, ...data.history].filter(Boolean);
    return weeks.find((w) => w.event === event) ?? weeks[0];
  }

  openScoutPlayerCard(id, openerEl) {
    const week = this.getScoutWeek();
    const player = [...week.xi, ...week.bench].find((p) => p.id === id);
    const isNext = week === this.scoutTeam.data.next;
    this.openPlayerCard({
      player: {
        ...player,
        status: player.status ?? "a",
        ep_next: isNext ? player.xp : null,
      },
      opener: `[data-scout-action="player"][data-id="${id}"]`,
      openerEl,
    });
  }

  renderScoutTeam() {
    const section = document.getElementById("scoutTeamSection");
    if (section.classList.contains("hidden")) return;
    const { data, error, loading } = this.scoutTeam;

    const errorHtml = error
      ? `
        <div class="card fpl-link-retry">
          <p class="fpl-link-error" role="alert">${this.escapeHtml(error)}</p>
          <button class="btn fpl-link-secondary" type="button" data-scout-action="reload">Try again</button>
        </div>`
      : "";
    if (!data) {
      section.innerHTML =
        errorHtml ||
        `<div class="card">${this.renderFplLoading("Loading the Scout team...")}</div>`;
      return;
    }

    const focused = section.contains(document.activeElement)
      ? document.activeElement.dataset
      : null;
    const chipsScroll = section.querySelector(".scout-weeks")?.scrollLeft ?? 0;
    section.innerHTML = `
      ${errorHtml}
      ${data.next ? this.renderScoutSoFar(data.next) : ""}
      ${this.renderScoutWeekCard(data)}
      ${this.renderScoutSeason(data)}`;
    const chips = section.querySelector(".scout-weeks");
    if (chips) chips.scrollLeft = chipsScroll;
    if (focused?.scoutAction) {
      section
        .querySelector(
          `[data-scout-action="${focused.scoutAction}"][data-id="${focused.id}"]`
        )
        ?.focus({ preventScroll: true });
    }
  }

  getManagerFirstName(manager) {
    const name = (manager || "").split(" ")[0];
    return this.escapeHtml(name.charAt(0).toUpperCase() + name.slice(1));
  }

  renderScoutSoFar({ event, xp, managers }) {
    const named = (list) =>
      list
        .map((m) => `${this.getManagerFirstName(m.manager)} (${m.xp.toFixed(1)})`)
        .join(", ");
    const lower = managers.filter((m) => m.xp < xp).sort((a, b) => a.xp - b.xp);
    const level = managers.filter((m) => m.xp === xp);
    let comparison = "";
    if (lower.length) {
      comparison = ` · more than ${named(lower)}. Pick up someone better before the deadline.`;
    } else if (level.length) {
      comparison = ` · level with ${named(level)}.`;
    } else if (managers.length) {
      comparison = " · less than every team.";
    }
    return `
      <div class="card">
        <div class="fpl-view-header">
          <h3>GW${Number(event)} · Scout team so far</h3>
          <p>Today's free agents, by expected points</p>
        </div>
        <p class="scout-verdict"><strong>${xp.toFixed(1)} xP</strong>${comparison}</p>
      </div>`;
  }

  renderScoutWeekCard(data) {
    const week = this.getScoutWeek();
    if (!week) {
      return `<div class="card"><p class="empty-state">No upcoming gameweek</p></div>`;
    }
    const isNext = week === data.next;
    const chip = (w) => `
      <button class="filter-chip ${w === week ? "active" : ""}" type="button" data-scout-action="week" data-id="${Number(w.event)}" aria-pressed="${w === week}">${Number(w.event)}${w === data.next ? " · next" : ""}</button>`;

    const subtitle = isNext
      ? week.deadline
        ? `Deadline ${this.formatFplTime(week.deadline)}`
        : "Next gameweek"
      : `Gameweek ${Number(week.event)}${week.state === "live" ? ", in progress" : ""}`;
    const note = isNext
      ? "As it stands: today's free agents. It is settled at the deadline from the squad saved then, so a free agent someone picks up before the deadline drops out."
      : "From the squad saved just before the deadline.";

    const row = (position) => `
      <div class="pitch-row ${position.toLowerCase()}">${week.xi
        .filter((p) => p.position === position)
        .map((p) => this.renderScoutPlayer(p, week, isNext))
        .join("")}</div>`;
    const benchLabel = (p, i) => {
      if (isNext) return ["Sub GK", "1st sub", "2nd sub", "3rd sub"][i] ?? "";
      return p.subbed_off ? "Subbed off" : "Unused";
    };

    return `
      <div class="card">
        <div class="scout-head">
          <div class="fpl-view-header">
            <h3>Scout team</h3>
            <p>${subtitle}</p>
          </div>
          <div class="scout-weeks" role="group" aria-label="Gameweek">
            ${[data.next, ...data.history].filter(Boolean).map(chip).join("")}
          </div>
        </div>
        <div class="scout-body">
        <div class="scout-side">${this.renderScoutSummary(week, isNext)}</div>
        <div class="pitch-container">
          <div class="pitch">
            ${["GK", "DEF", "MID", "FWD"].map(row).join("")}
          </div>
          <div class="bench-section">
            <div class="bench-title">${isNext ? "Bench, in the order they come on" : "Bench"}</div>
            <div class="bench-players">
              ${week.bench
                .map(
                  (p, i) =>
                    `<div class="fpl-bench-slot ${p.subbed_off ? "is-off" : ""}"><span>${benchLabel(p, i)}</span>${this.renderScoutPlayer(p, week, isNext)}</div>`
                )
                .join("")}
            </div>
          </div>
        </div>
        <div class="scout-after">
          ${isNext ? "" : this.renderScoutManagers(week)}
          <p class="scout-note">${note}</p>
        </div>
        </div>
      </div>`;
  }

  renderScoutSummary(week, isNext) {
    const stat = (value, label, extra = "") => `
      <div>
        <strong>${value}</strong>
        <span>${label}</span>
        ${extra ? `<small>${extra}</small>` : ""}
      </div>`;
    const league = isNext ? week.league_xp : week.league_points;
    const positions = {
      GK: "Goalkeeper",
      DEF: "Defence",
      MID: "Midfield",
      FWD: "Attack",
    };
    return `
      <div class="scout-summary">
        ${stat(this.escapeHtml(week.formation), "formation")}
        ${
          isNext
            ? stat(week.xp.toFixed(1), "expected points")
            : stat(
                Number(week.points),
                week.state === "live" ? "points so far" : "points",
                `${week.xp.toFixed(1)} expected`
              )
        }
        ${
          league == null
            ? ""
            : stat(
                league.toFixed(1),
                isNext ? "League expected" : "League average",
                isNext
                  ? ""
                  : `${this.formatOrdinal(Number(week.rank))} of ${week.managers.length + 1}`
              )
        }
      </div>
      <div class="scout-lines">
        <h4>The XI</h4>
        <div>
          ${week.by_position
            .map(
              ({ position, count, value }) => `
            <p><span>${positions[position]} ×${Number(count)}</span><strong>${
              isNext ? value.toFixed(1) : Number(value)
            }</strong></p>`
            )
            .join("")}
        </div>
      </div>`;
  }

  formatOrdinal(n) {
    const teen = n % 100 >= 11 && n % 100 <= 13;
    return n + ((!teen && ["", "st", "nd", "rd"][n % 10]) || "th");
  }

  renderScoutPlayer(player, week, isNext) {
    const xp = Number(player.xp).toFixed(1);
    let stats;
    if (isNext) {
      stats = `
        <span class="fpl-pick-ep">${xp}<small>xP</small></span>
        <span class="player-points-tag fixture-display">${this.escapeHtml(player.opponent_label)}</span>`;
    } else {
      const played = player.minutes > 0;
      // Mid-gameweek, no minutes may just mean the match has not started
      const missedOut =
        !played && (week.state === "done" || player.fixtures_finished);
      const pointsClass = !played
        ? "finished"
        : week.state === "live"
          ? "has-points"
          : "";
      stats = `
        <span class="player-points-tag ${pointsClass}">${Number(player.points)}</span>
        <span class="scout-player-note">${missedOut ? "Didn't play" : `${xp} xP`}</span>`;
    }
    return `
      <button class="player-card fpl-pick-card" type="button" data-scout-action="player" data-id="${Number(player.id)}" aria-haspopup="dialog">
        <span class="jersey">
          ${this.renderFplJersey({
            code: player.code,
            team_short: player.team,
            pos: player.position,
          })}
          ${player.came_on ? '<span class="auto-badge">SUB</span>' : ""}
        </span>
        <span class="player-name-tag">${this.escapeHtml(player.web_name)}</span>
        ${stats}
      </button>`;
  }

  renderScoutManagers({ managers, points, state }) {
    if (!managers.length) return "";
    const verdict = (m) => {
      if (m.points === points) return ["", "Level with the Scout"];
      const won = m.points > points;
      if (state === "live") {
        return won ? ["is-up", "Ahead of the Scout"] : ["is-down", "Behind the Scout"];
      }
      return won ? ["is-up", "Beat the Scout"] : ["is-down", "Lost to the Scout"];
    };
    return `
      <ul class="scout-managers">
        ${[...managers]
          .sort((a, b) => b.points - a.points)
          .map((m) => {
            const [className, text] = verdict(m);
            return `
          <li>
            <span>${this.getManagerFirstName(m.manager)}</span>
            <strong>${Number(m.points)}</strong>
            <span class="${className}">${text}</span>
          </li>`;
          })
          .join("")}
      </ul>`;
  }

  // [3, 5, 6, 7] -> "3, 5-7"
  formatGameweeks(events) {
    const ranges = [];
    for (const event of events) {
      const last = ranges[ranges.length - 1];
      if (last && event === last[1] + 1) last[1] = event;
      else ranges.push([event, event]);
    }
    return ranges.map(([a, b]) => (a === b ? a : `${a}-${b}`)).join(", ");
  }

  renderScoutSeason({ season, history, history_error: failed, stored }) {
    if (!season) {
      let text =
        "Results start with the first gameweek whose deadline passes from now on.";
      if (failed) text = "Past results could not be loaded. Try again later.";
      else if (history.length) text = "Man vs Scout starts once this gameweek is finished.";
      else if (!stored) text = "Results are not being saved right now.";
      return `<p class="scout-quiet">${text}</p>`;
    }

    const { events, scout_points: scoutPoints, managers } = season;
    const incomplete = failed
      ? `<p class="scout-table-note" role="status">Past results could not be loaded for every manager. Try again later.</p>`
      : "";
    const rows = [
      ...managers.map((m) => ({
        name: this.getManagerFirstName(m.manager),
        points: m.points,
        record: [m.won, m.lost, ...(m.drawn ? [m.drawn] : [])].map(Number).join("-"),
        diff: Number(m.diff),
      })),
      { name: "Scout team", points: scoutPoints, isScout: true },
    ].sort((a, b) => b.points - a.points);
    const rank = (row) => 1 + rows.filter((r) => r.points > row.points).length;
    const diffCell = ({ diff, isScout }) => {
      if (isScout) return "<td>-</td>";
      const className = diff > 0 ? "is-up" : diff < 0 ? "is-down" : "";
      return `<td class="${className}">${diff > 0 ? "+" : ""}${diff}</td>`;
    };
    return `
      <div class="card">
        <div class="fpl-view-header">
          <h3>Man vs Scout</h3>
          <p>Every gameweek you play the Scout team: score more than it and you win the week. Points are totals over ${
            events.length === 1 ? "gameweek" : "gameweeks"
          } ${this.formatGameweeks(events.map(Number))}, <span class="scout-nowrap">W-L</span> counts the weeks, and vs Scout is your points minus the Scout's.</p>
        </div>
        <table class="scout-table">
          <thead>
            <tr><th>#</th><th>Manager</th><th>Points</th><th>W-L</th><th>vs Scout</th></tr>
          </thead>
          <tbody>
            ${rows
              .map(
                (r) => `
              <tr class="${r.isScout ? "is-scout" : ""}">
                <td>${rank(r)}</td>
                <td>${r.name}</td>
                <td>${Number(r.points)}</td>
                <td>${r.isScout ? "-" : r.record}</td>
                ${diffCell(r)}
              </tr>`
              )
              .join("")}
          </tbody>
        </table>
        ${incomplete}
      </div>`;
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

  // For text between tags. Zero is a value here, not a missing one.
  escapeHtml(text) {
    if (text == null) return "";
    const div = document.createElement("div");
    div.textContent = text;
    return div.innerHTML;
  }

  // For attribute values: innerHTML leaves quotes as they are, and one would
  // end the attribute
  escapeAttr(value) {
    return this.escapeHtml(value).replace(/"/g, "&quot;").replace(/'/g, "&#39;");
  }
}

// Initialize app when DOM is ready
document.addEventListener("DOMContentLoaded", () => {
  window.app = new FPLDraftApp();
});
