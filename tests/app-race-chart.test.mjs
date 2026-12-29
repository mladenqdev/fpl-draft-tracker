import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, test } from 'node:test';
import { ANA, BORIS, CECA } from './helpers/app-fixtures.mjs';
import { deferred, loadApp, plain, reply, settle } from './helpers/app.mjs';

const story = (cumulative, extra = {}) => {
  const ids = Object.keys(cumulative).map(Number);
  return {
    gws: cumulative[ids[0]].map((_, i) => i + 1),
    series: ids.map((id) => ({ entry_id: id, entry_name: `Team ${id}`, manager: `Man ${id}`, cumulative: cumulative[id] })),
    ...extra
  };
};
const THREE = story({ [CECA]: [30, 60, 90, 130], [ANA]: [50, 90, 150, 200], [BORIS]: [60, 80, 150, 190] });
const crowd = (n) =>
  story(Object.fromEntries(Array.from({ length: n }, (_, i) => [500 - i, [10, 20, 30, 40 + (i % 3)]])));

function chartWorld(t, data = THREE, { width = 412, mode = 'gap', storage = {} } = {}) {
  const world = loadApp(t, { storage });
  const app = world.app();
  app.liveRaceState.mode = mode;
  const resize = (value) => {
    for (const el of world.$$('.race-plot')) el.clientWidth = value;
    world.resizeObservers.forEach((o) => o.connected && o.callback());
  };
  app.mountRaceChart(world.$('#raceCard'), data);
  resize(width);
  const [chart] = app.raceCharts;
  return { world, app, chart, resize, svg: () => world.$('.race-svg') };
}

describe('the figures behind the lines', () => {
  test('are the distance to the leader and the place, with ties sharing a place', (t) => {
    const { chart } = chartWorld(t);
    const by = (key) => Object.fromEntries(chart.series.map((s) => [s.id, plain(s[key])]));
    assert.deepEqual(by('gap'), { [ANA]: [-10, 0, 0, 0], [BORIS]: [0, -10, 0, -10], [CECA]: [-30, -30, -60, -70] });
    assert.deepEqual(by('place'), { [ANA]: [2, 1, 1, 1], [BORIS]: [1, 2, 1, 2], [CECA]: [3, 3, 3, 3] });
  });

  test('are listed from first to last', (t) => {
    assert.deepEqual(chartWorld(t).chart.series.map((s) => s.id), [ANA, BORIS, CECA]);
  });

  test('do not change the data they came from', (t) => {
    const before = structuredClone(THREE);
    chartWorld(t);
    assert.deepEqual(THREE, before);
  });
});

describe('colours', () => {
  test('follow the entry id, so a manager keeps one whatever the order of the data', (t) => {
    const { RACE_COLORS } = loadApp(t);
    for (const data of [THREE, { ...THREE, series: [...THREE.series].reverse() }]) {
      const { chart } = chartWorld(t, data);
      const colors = Object.fromEntries(chart.series.map((s) => [s.id, s.color]));
      assert.deepEqual(colors, { [ANA]: RACE_COLORS[0], [BORIS]: RACE_COLORS[1], [CECA]: RACE_COLORS[2] });
    }
  });

  test('sixteen managers get sixteen different ones', (t) => {
    const { chart } = chartWorld(t, crowd(16));
    assert.equal(new Set(chart.series.map((s) => s.color)).size, 16);
    assert.ok(chart.series.every((s) => /^#[0-9a-f]{6}$/.test(s.color)));
  });

  test('light badges get dark initials', (t) => {
    const { RaceChart } = loadApp(t);
    assert.deepEqual(['#ffffff', '#fde047', '#000000', '#059669'].map((c) => RaceChart.isLight(c)), [true, true, false, false]);
    const { svg } = chartWorld(t, crowd(16));
    assert.ok(svg().querySelectorAll('.on-light').length > 0);
  });

  test('lighten mixes with white', (t) => {
    const { RaceChart } = loadApp(t);
    assert.equal(RaceChart.lighten('#000000', 0.5), 'rgb(128,128,128)');
    assert.equal(RaceChart.lighten('#102030', 0), 'rgb(16,32,48)');
    assert.equal(RaceChart.lighten('#102030', 1), 'rgb(255,255,255)');
  });
});

describe('labels', () => {
  test('initials come from the first and last name, or two letters of one', (t) => {
    const { RaceChart } = loadApp(t);
    const names = { 'Ana One': 'AO', '  ana  maria   one ': 'AO', Boris: 'BO', 'šime đorđić': 'ŠĐ', X: 'X', '😀 Smith': '😀S' };
    for (const [name, initials] of Object.entries(names)) assert.equal(RaceChart.initials(name), initials);
  });

  test('places are ordinals', (t) => {
    const { RaceChart } = loadApp(t);
    assert.deepEqual([1, 2, 3, 4, 11, 12, 13, 16].map((n) => RaceChart.ordinal(n)), ['1st', '2nd', '3rd', '4th', '11th', '12th', '13th', '16th']);
  });
});

describe('the curve', () => {
  const numbers = (path) => path.match(/-?\d+(\.\d+)?/g).map(Number);

  test('goes through every point', (t) => {
    const { RaceChart } = loadApp(t);
    const points = [{ x: 0, y: 5 }, { x: 10, y: 40 }, { x: 20, y: 10 }, { x: 30, y: 10 }];
    const path = RaceChart.curve(points);
    assert.ok(path.startsWith('M0.0,5.0C'));
    const ends = path.split('C').slice(1).map((segment) => numbers(segment).slice(-2));
    assert.deepEqual(ends, points.slice(1).map((p) => [p.x, p.y]));
  });

  test('never leaves the range of the two points it joins', (t) => {
    const { RaceChart } = loadApp(t);
    let seed = 1;
    const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
    for (let round = 0; round < 50; round++) {
      const points = Array.from({ length: 8 }, (_, i) => ({ x: i * 10, y: Math.round(random() * 100) }));
      RaceChart.curve(points).split('C').slice(1).forEach((segment, i) => {
        const [, y1, , y2] = numbers(segment);
        const [low, high] = [points[i].y, points[i + 1].y].sort((a, b) => a - b);
        // A cubic stays within its control points; 0.05 is the rounding
        for (const y of [y1, y2]) assert.ok(y >= low - 0.05 && y <= high + 0.05, `round ${round}, segment ${i}`);
      });
    }
  });

  test('handles one and two gameweeks', (t) => {
    const { RaceChart } = loadApp(t);
    assert.equal(RaceChart.curve([{ x: 3, y: 4 }]), 'M3.0,4.0');
    assert.equal(RaceChart.curve([{ x: 0, y: 0 }, { x: 30, y: 60 }]), 'M0.0,0.0C10.0,20.0 20.0,40.0 30.0,60.0');
  });
});

describe('the layout', () => {
  const layouts = [['three teams', THREE], ['sixteen teams', crowd(16)], ['one gameweek', story({ [ANA]: [50], [BORIS]: [40] })]];
  const LONG = story({ [ANA]: Array.from({ length: 38 }, (_, i) => i * 60), [BORIS]: Array.from({ length: 38 }, (_, i) => i * 45) });

  for (const mode of ['gap', 'place']) {
    for (const width of [288, 412, 1200]) {
      test(`keeps everything inside the picture: ${mode}, ${width} wide`, (t) => {
        for (const [name, data] of [...layouts, ['a full season', LONG]]) {
          const { chart } = chartWorld(t, data, { width, mode });
          const g = chart.layout(width);
          const xs = data.gws.map((_, i) => g.x(i));
          assert.ok(xs.every((x) => x >= g.left - 0.01 && x <= g.right + 0.01), name);
          assert.ok(g.left > 0 && g.badgeX + 17 <= width, `${name}: badges reach ${g.badgeX + 17} of ${width}`);
          for (const s of chart.series) for (const v of s[mode]) assert.ok(g.y(v) >= g.top - 0.01 && g.y(v) <= g.bottom + 0.01, name);
          assert.ok(g.height > g.bottom, name);
        }
      });
    }
  }

  test('has a readable number of round steps down to the last team', (t) => {
    for (const lowest of [1, 6, 7, 8, 49, 70, 71, 349, 3000]) {
      const { chart } = chartWorld(t, story({ [ANA]: [lowest], [BORIS]: [0] }));
      const { ticks } = chart.layout(412);
      assert.equal(ticks[0], 0);
      assert.ok(ticks.at(-1) <= -lowest && ticks.length <= 8, `${lowest}: ${ticks}`);
    }
  });

  test('puts the leader on top in both modes', (t) => {
    for (const mode of ['gap', 'place']) {
      const { chart } = chartWorld(t, THREE, { mode });
      const g = chart.layout(412);
      const last = (id) => g.y(chart.series.find((s) => s.id === id)[mode][3]);
      assert.equal(last(ANA), g.top);
      assert.ok(last(ANA) < last(BORIS) && last(BORIS) < last(CECA));
    }
  });

  test('teams that are all level do not divide by zero', (t) => {
    const { chart } = chartWorld(t, story({ [ANA]: [10], [BORIS]: [10] }));
    const g = chart.layout(412);
    assert.ok(Number.isFinite(g.y(0)) && Number.isFinite(g.x(0)));
  });

  test('turns and thins out the gameweek labels when they do not fit', (t) => {
    const labels = ({ svg }) => svg().querySelectorAll('.race-axis-label').filter((l) => l.text.startsWith('GW')).length;
    const narrow = chartWorld(t, LONG, { width: 412 });
    assert.equal(narrow.chart.geom.rotate, true);
    assert.ok(labels(narrow) < 38);
    const wide = chartWorld(t, THREE, { width: 1200 });
    assert.equal(wide.chart.geom.rotate, false);
    assert.equal(labels(wide), 4);
  });
});

describe('badges at the end of the lines', () => {
  const spread = (t, ys, r = 12) => {
    const { chart } = chartWorld(t);
    const badges = ys.map((y) => ({ y, r }));
    chart.spreadBadges(badges, 20, 310);
    return badges.map((b) => b.y);
  };

  test('that would overlap move apart and keep their order', (t) => {
    const ys = spread(t, [20, 21, 22, 200]);
    for (let i = 1; i < 3; i++) assert.ok(ys[i] - ys[i - 1] >= 26.8, String(ys));
    assert.ok(ys[0] >= 20 && ys.at(-1) <= 310);
    assert.equal(ys[3], 200);
  });

  test('that do not overlap stay where they are', (t) => {
    assert.deepEqual(spread(t, [20, 100, 310]), [20, 100, 310]);
  });

  test('stay inside the plot at the bottom edge too', (t) => {
    const ys = spread(t, [308, 309, 310]);
    assert.ok(ys.every((y) => y >= 20 && y <= 310));
    assert.ok(ys[1] - ys[0] >= 26.8);
  });

  test('get a connecting line when they moved', (t) => {
    const close = chartWorld(t, story({ [ANA]: [100], [BORIS]: [99], [CECA]: [1] }));
    assert.equal(close.chart.geom.spread, true);
    const apart = chartWorld(t, story({ [ANA]: [100], [BORIS]: [50], [CECA]: [1] }));
    assert.equal(apart.chart.geom.spread, false);
  });
});

describe('the highlighted team', () => {
  test('is the default team, or the leader when there is none in this league', (t) => {
    assert.equal(chartWorld(t, THREE, { storage: { fpl_default_team: CECA } }).chart.highlightId, CECA);
    assert.equal(chartWorld(t, THREE, { storage: { fpl_default_team: 999 } }).chart.highlightId, ANA);
    assert.equal(chartWorld(t).chart.highlightId, ANA);
  });

  test('changes with a tap on a chip and is the only one with dots', (t) => {
    const { world, chart, svg } = chartWorld(t);
    world.$(`.race-chip[data-entry="${CECA}"]`).click();
    assert.equal(chart.highlightId, CECA);
    assert.deepEqual(world.$$('.race-chip').map((c) => c.getAttribute('aria-pressed')), ['false', 'false', 'true']);
    assert.equal(svg().querySelectorAll('.race-dot').length, 4);
    assert.equal(svg().querySelectorAll('.race-line').length, 2);
  });
});

describe('the two views', () => {
  test('switch with the buttons above the chart', (t) => {
    const { world, svg } = chartWorld(t);
    assert.match(svg().text, /Points behind the leader/);
    world.$('[data-mode="place"]').click();
    assert.match(svg().text, /Place in the table/);
    assert.match(svg().text, /1st/);
    assert.equal(world.$('[data-mode="place"]').getAttribute('aria-pressed'), 'true');
    assert.equal(world.$('[data-mode="gap"]').getAttribute('aria-pressed'), 'false');
  });

  test('describe themselves for a screen reader', (t) => {
    const { world, svg } = chartWorld(t);
    const label = () => svg().firstElementChild.getAttribute('aria-label');
    assert.equal(label(), 'Points behind the leader after GW4. Team 101: leader, Team 102: -10 pts, Team 103: -70 pts');
    world.$('[data-mode="place"]').click();
    assert.equal(label(), 'Place in the table after GW4. Team 101: 1st, Team 102: 2nd, Team 103: 3rd');
  });
});

describe('the tooltip', () => {
  test('shows the gameweek under the finger, in the order of that gameweek', (t) => {
    const { world, chart, svg } = chartWorld(t);
    svg().fire('click', { clientX: chart.geom.x(0) });
    assert.equal(world.$('.race-tooltip').classList.contains('hidden'), false);
    assert.equal(world.$('.race-tooltip').text, 'GW1 Team 102 : leader Team 101 : -10 pts Team 103 : -30 pts');
    assert.equal(world.$$('.race-marker').length, 3);
  });

  test('follows the mouse but not a finger, and hides outside the chart', (t) => {
    const { world, chart, svg } = chartWorld(t);
    const hidden = () => world.$('.race-tooltip').classList.contains('hidden');
    svg().fire('pointermove', { clientX: chart.geom.x(2), pointerType: 'touch' });
    assert.equal(hidden(), true);
    svg().fire('pointermove', { clientX: chart.geom.x(2), pointerType: 'mouse' });
    assert.match(world.$('.race-tooltip').text, /^GW3/);
    svg().fire('pointerleave', { pointerType: 'mouse' });
    assert.equal(hidden(), true);
    svg().fire('click', { clientX: chart.geom.x(3) });
    world.$('#leagueName').fire('pointerdown');
    assert.equal(hidden(), true);
    svg().fire('click', { clientX: -60 });
    assert.equal(hidden(), true);
  });
});

describe('size changes', () => {
  test('nothing is drawn while the tab is hidden, and everything when it opens', (t) => {
    const { chart, resize, svg } = chartWorld(t, THREE, { width: 0 });
    assert.equal(svg().innerHTML, '');
    resize(412);
    assert.equal(chart.geom.width, 412);
  });

  test('coming back to a hidden tab draws again at once', (t) => {
    const { world, chart, resize, svg } = chartWorld(t);
    resize(0);
    svg().innerHTML = '';
    resize(412);
    assert.notEqual(svg().innerHTML, '');
    assert.equal(chart.geom.width, 412);
    assert.deepEqual(world.clock.pending(), []);
  });

  test('a rotation redraws once, after it settles', (t) => {
    const { world, chart, resize } = chartWorld(t);
    resize(600);
    resize(800);
    assert.equal(chart.geom.width, 412);
    world.clock.tick(120);
    assert.equal(chart.geom.width, 800);
  });
});

describe('removing a chart', () => {
  test('lets go of the page and of its place in the shared state', (t) => {
    const { world, app } = chartWorld(t);
    const before = world.document.listeners.length;
    app.destroyRaceCharts(world.$('#raceCard'));
    assert.equal(world.document.listeners.length, before - 1);
    assert.deepEqual(world.resizeObservers.map((o) => o.connected), [false]);
    assert.equal(app.raceCharts.size, 0);
    assert.equal(app.liveRaceState.charts.size, 0);
    assert.equal(world.$('.race-body').innerHTML, '');
  });

  test('leaves charts in other parts of the page alone', (t) => {
    const { world, app } = chartWorld(t);
    app.destroyRaceCharts(world.$('#legacyContainer'));
    assert.equal(app.raceCharts.size, 1);
  });
});

describe('loading the race', () => {
  const load = async (t, answer) => {
    const world = loadApp(t, { fetch: { '/api/league/1/story': answer } });
    const app = world.app({ leagueId: '1' });
    await app.loadRaceData();
    return { world, app, body: world.$('#raceCard .race-body') };
  };

  test('draws the chart and the records', async (t) => {
    const records = { highest_gw: { manager: 'Ana One', gw: 3, points: 92 } };
    const { world, app } = await load(t, { ...THREE, records });
    assert.equal(app.raceCharts.size, 1);
    assert.match(world.$('#raceRecordsCard').text, /Highest gameweek 92 pts Ana One · GW3/);
    assert.equal(world.$('#raceRecordsCard').classList.contains('hidden'), false);
  });

  test('has a text for a league without data and for a season that has not started', async (t) => {
    assert.equal((await load(t, { gws: [1], series: [] })).body.text, 'No race data available');
    assert.equal((await load(t, { gws: [], series: THREE.series })).body.text, 'The race starts once GW1 has been played');
  });

  test('a failure is shown and can be repeated', async (t) => {
    const answers = [reply(500, {}), THREE];
    const { world, app, body } = await load(t, () => answers.shift());
    assert.match(body.text, /Failed to load season race/);
    await app.loadRaceData();
    assert.equal(app.raceCharts.size, 1);
    await app.loadRaceData();
    assert.equal(world.requests.length, 2);
  });

  test('is asked for once while the answer is on its way', async (t) => {
    const answer = deferred();
    const world = loadApp(t, { fetch: { '/api/league/1/story': () => answer.promise } });
    const app = world.app({ leagueId: '1' });
    app.loadRaceData();
    app.loadRaceData();
    answer.resolve(THREE);
    await settle();
    assert.equal(world.requests.length, 1);
  });
});

test('last season from static/legacy draws from start to end', (t) => {
  const { story: last } = JSON.parse(readFileSync(new URL('../static/legacy/2025-26.json', import.meta.url), 'utf8'));
  const { chart, svg } = chartWorld(t, last);
  assert.equal(chart.series.length, last.series.length);
  assert.equal(chart.geom.ticks[0], 0);
  assert.ok(!svg().innerHTML.includes('NaN'));
});
