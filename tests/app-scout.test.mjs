import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { ANA, BORIS, CECA, STANDINGS } from './helpers/app-fixtures.mjs';
import { deferred, loadApp, plain, reply, settle, squash } from './helpers/app.mjs';

const player = (id, position, extra = {}) => ({
  id, code: 100 + id, web_name: `S${id}`, position, team: 'ARS', xp: 5, opponent_label: 'CHE (H)', news: '', status: 'a', ...extra
});
const manager = (entry_id, name, extra) => ({ entry_id, manager: name, entry_name: 'T', ...extra });

const NEXT = {
  event: 19,
  deadline: '2026-12-30T11:30:00Z',
  formation: '1-1-1',
  xp: 48.2,
  by_position: [{ position: 'GK', count: 1, value: 4 }, { position: 'DEF', count: 1, value: 12.34 }],
  xi: [player(1, 'GK'), player(2, 'DEF'), player(3, 'MID'), player(4, 'FWD')],
  bench: [player(5, 'GK'), player(6, 'DEF'), player(7, 'MID'), player(8, 'FWD')],
  managers: [manager(ANA, 'ana one', { xp: 51 }), manager(BORIS, 'Boris Two', { xp: 44.5 }), manager(CECA, 'Ceca Three', { xp: 40 })],
  league_xp: 45.2
};
const week = (event, extra = {}) => ({
  event, state: 'done', formation: '1-1-1', xp: 50.1, points: 40, rank: 2, league_points: 41.7,
  by_position: [{ position: 'MID', count: 1, value: 8 }],
  xi: [player(1, 'GK', { minutes: 90, points: 6 }), player(2, 'DEF', { minutes: 0, points: 0 }), player(3, 'MID', { minutes: 30, points: 2, came_on: true })],
  bench: [player(9, 'MID', { minutes: 0, points: 0, subbed_off: true }), player(8, 'FWD', { minutes: 0, points: 0 })],
  managers: [manager(ANA, 'ana one', { points: 40 }), manager(BORIS, 'Boris Two', { points: 55 }), manager(CECA, 'Ceca Three', { points: 30 })],
  ...extra
});
const view = (extra = {}) => ({ next: NEXT, history: [week(18), week(17, { points: 60 })], season: null, history_error: false, stored: true, ...extra });

function scoutWorld(t, data, { fetch = {}, fields = {} } = {}) {
  const world = loadApp(t, { fetch });
  const app = world.app({ leagueId: '1', standingsData: STANDINGS, currentTab: 'live', currentLiveSubTab: 'scout', ...fields });
  if (data) app.scoutTeam = { data, loadedAt: world.clock.Date.now() };
  app.setupScoutTeam();
  app.toggleScoutTeam(true);
  return { world, app, section: world.$('#scoutTeamSection') };
}

describe('which gameweek is shown', () => {
  test('the chosen one, the next at first, and the latest result when there is no next', (t) => {
    const { app } = scoutWorld(t, view());
    assert.equal(app.getScoutWeek().event, 19);
    app.scoutTeam.event = 17;
    assert.equal(app.getScoutWeek().event, 17);
    app.scoutTeam.event = 5;
    assert.equal(app.getScoutWeek().event, 19);
    app.scoutTeam = { data: view({ next: null }) };
    assert.equal(app.getScoutWeek().event, 18);
    app.scoutTeam = { data: view({ next: null, history: [] }) };
    assert.equal(app.getScoutWeek(), undefined);
  });

  test('changes with the chips', (t) => {
    const { section } = scoutWorld(t, view());
    const chips = () => section.querySelectorAll('.scout-weeks .filter-chip');
    assert.deepEqual(chips().map((c) => c.text), ['19 · next', '18', '17']);
    chips()[2].click();
    assert.deepEqual(chips().map((c) => c.getAttribute('aria-pressed')), ['false', 'false', 'true']);
    assert.equal(section.querySelector('.scout-head p').text, 'Gameweek 17');
  });
});

describe('the comparison with the managers so far', () => {
  const verdict = (t, xp, managers = NEXT.managers) => {
    const world = loadApp(t);
    const host = world.document.createElement('div');
    host.innerHTML = world.app().renderScoutSoFar({ event: 19, xp, managers });
    return host.querySelector('.scout-verdict').text;
  };

  test('names those with less, weakest first', (t) => {
    assert.equal(verdict(t, 48.2), '48.2 xP · more than Ceca (40.0), Boris (44.5). Pick up someone better before the deadline.');
  });

  test('says level or less when nobody has less', (t) => {
    assert.equal(verdict(t, 40), '40.0 xP · level with Ceca (40.0).');
    assert.equal(verdict(t, 39.9), '39.9 xP · less than every team.');
  });

  test('says nothing more without managers to compare with', (t) => {
    assert.equal(verdict(t, 40, []), '40.0 xP');
  });
});

describe('the next team', () => {
  test('has the deadline, the expected points and the bench in the order they come on', (t) => {
    const { section } = scoutWorld(t, view());
    assert.equal(squash(section.querySelector('.scout-head p').text), 'Deadline Wed, Dec 30, 11:30 AM');
    assert.deepEqual(section.querySelector('.scout-summary').elements.map((d) => d.elements.map((e) => e.text)), [
      ['1-1-1', 'formation'], ['48.2', 'expected points'], ['45.2', 'League expected']
    ]);
    assert.deepEqual(section.querySelectorAll('.scout-lines p').map((p) => p.text), ['Goalkeeper ×14.0', 'Defence ×112.3']);
    assert.deepEqual(section.querySelectorAll('.fpl-bench-slot').map((s) => s.firstElementChild.text), ['Sub GK', '1st sub', '2nd sub', '3rd sub']);
    assert.deepEqual(section.querySelectorAll('.pitch-row').map((r) => r.elements.length), [1, 1, 1, 1]);
    assert.equal(section.querySelector('.fpl-pick-ep').text, '5.0xP');
    assert.equal(section.querySelector('.scout-managers'), null);
  });

  test('without an upcoming gameweek or results there is a text', (t) => {
    const { section } = scoutWorld(t, view({ next: null, history: [] }));
    assert.match(section.text, /No upcoming gameweek/);
  });
});

describe('a finished gameweek', () => {
  const finished = (t, extra) => {
    const { app, section } = scoutWorld(t, view({ history: [week(18, extra)] }));
    app.scoutTeam.event = 18;
    app.renderScoutTeam();
    return section;
  };
  const notes = (section) => section.querySelectorAll('.scout-player-note').map((n) => n.text);

  test('has the points, what was expected and the place among the managers', (t) => {
    const summary = finished(t).querySelector('.scout-summary').elements.map((d) => d.elements.map((e) => e.text));
    assert.deepEqual(summary, [['1-1-1', 'formation'], ['40', 'points', '50.1 expected'], ['41.7', 'League average', '2nd of 4']]);
  });

  test('tells who beat the Scout, best manager first', (t) => {
    assert.deepEqual(finished(t).querySelectorAll('.scout-managers li').map((li) => li.elements.map((e) => e.text)), [
      ['Boris', '55', 'Beat the Scout'],
      ['Ana', '40', 'Level with the Scout'],
      ['Ceca', '30', 'Lost to the Scout']
    ]);
  });

  test('marks who came on, who was taken off and who did not play', (t) => {
    const section = finished(t);
    assert.equal(section.querySelector('[data-id="3"] .auto-badge').text, 'SUB');
    assert.deepEqual(section.querySelectorAll('.fpl-bench-slot').map((s) => s.firstElementChild.text), ['Subbed off', 'Unused']);
    assert.deepEqual(notes(section), ['5.0 xP', "Didn't play", '5.0 xP', "Didn't play", "Didn't play"]);
  });

  test('while it is played speaks of being ahead, and nobody has missed out before his match is over', (t) => {
    const live = finished(t, {
      state: 'live',
      xi: [player(1, 'GK', { minutes: 0, points: 0, fixtures_finished: false }), player(2, 'DEF', { minutes: 0, points: 0, fixtures_finished: true })],
      bench: []
    });
    assert.equal(live.querySelector('.scout-head p').text, 'Gameweek 18, in progress');
    assert.deepEqual(notes(live), ['5.0 xP', "Didn't play"]);
    assert.deepEqual(live.querySelectorAll('.scout-managers li').map((li) => li.elements[2].text), ['Ahead of the Scout', 'Level with the Scout', 'Behind the Scout']);
    assert.match(live.querySelector('.scout-summary').text, /points so far/);
  });
});

describe('Man vs Scout', () => {
  const season = {
    events: [15, 17, 18],
    scout_points: 150,
    managers: [
      { manager: 'ana one', points: 150, won: 1, lost: 1, drawn: 1, diff: 0 },
      { manager: 'Boris Two', points: 171, won: 2, lost: 1, drawn: 0, diff: 21 },
      { manager: 'Ceca Three', points: 90, won: 0, lost: 3, drawn: 0, diff: -60 }
    ]
  };

  test('ranks everybody and the Scout by points, with shared places', (t) => {
    const { section } = scoutWorld(t, view({ season }));
    const rows = section.querySelectorAll('.scout-table tbody tr');
    assert.deepEqual(rows.map((r) => r.elements.map((e) => e.text)), [
      ['1', 'Boris', '171', '2-1', '+21'],
      ['2', 'Ana', '150', '1-1-1', '0'],
      ['2', 'Scout team', '150', '-', '-'],
      ['4', 'Ceca', '90', '0-3', '-60']
    ]);
    assert.deepEqual(rows.map((r) => r.elements[4].classList.names[0]), ['is-up', undefined, undefined, 'is-down']);
    assert.deepEqual(rows.map((r) => r.classList.contains('is-scout')), [false, false, true, false]);
  });

  test('is named as the season\'s table, with the gameweeks it adds up', (t) => {
    const header = (events) =>
      scoutWorld(t, view({ season: { ...season, events } })).section.querySelector('.scout-table').parent.querySelector('h3');
    assert.equal(header([15, 17, 18]).text, 'Man vs Scout · Season GW15, 17-18');
    assert.equal(header([15, 17, 18]).querySelector('.scout-season-range').text, 'GW15, 17-18');
    assert.equal(header([18]).text, 'Man vs Scout · Season GW18');
    assert.equal(header([18, 19]).text, 'Man vs Scout · Season GW18-19');
  });

  test('leaves out who could not be loaded and says so under the table', (t) => {
    const partial = { ...season, managers: season.managers.slice(0, 1) };
    const { section } = scoutWorld(t, view({ season: partial, history_error: true }));
    const rows = section.querySelectorAll('.scout-table tbody tr');
    assert.equal(rows.length, 2);
    assert.ok(rows.every((r) => r.elements.length === 5 && !/undefined|NaN/.test(r.text)));
    const table = section.querySelector('.scout-table');
    assert.equal(table.nextElementSibling.text, 'Past results could not be loaded for every manager. Try again later.');
  });

  test('has only the Scout when nobody could be loaded', (t) => {
    const { section } = scoutWorld(t, view({ season: { ...season, managers: [] }, history_error: true }));
    assert.deepEqual(section.querySelectorAll('.scout-table tbody tr').map((r) => r.elements[1].text), ['Scout team']);
    assert.ok(section.querySelector('.scout-table-note'));
  });

  test('says nothing about missing results when none are', (t) => {
    const { section } = scoutWorld(t, view({ season }));
    assert.equal(section.querySelector('.scout-table-note'), null);
  });

  test('before the first result explains what is missing', (t) => {
    const text = (extra) => scoutWorld(t, view({ season: null, ...extra })).section.querySelector('.scout-quiet').text;
    assert.match(text({ history: [] }), /Results start with the first gameweek/);
    assert.match(text({}), /starts once this gameweek is finished/);
    assert.match(text({ history: [], stored: false }), /not being saved/);
    assert.match(text({ history: [], history_error: true }), /could not be loaded/);
  });
});

describe('loading the Scout team', () => {
  const URL_1 = '/api/league/1/scout-team';

  test('asks once a minute at most', async (t) => {
    const { world, app } = scoutWorld(t, null, { fetch: { [URL_1]: view() } });
    app.loadScoutTeam();
    app.loadScoutTeam();
    await settle();
    app.loadScoutTeam();
    assert.equal(world.requests.length, 1);
    world.clock.tick(60_000);
    app.loadScoutTeam();
    assert.equal(world.requests.length, 2);
    await settle();
  });

  test('is not asked for while another segment is open or in a guest league', (t) => {
    const { world, app } = scoutWorld(t, null);
    app.currentLiveSubTab = 'live';
    app.loadScoutTeam();
    Object.assign(app, { currentLiveSubTab: 'scout', isHomeLeague: false });
    app.loadScoutTeam();
    assert.deepEqual(world.requests, []);
  });

  test('a failure is shown over the last known team and can be repeated at once', async (t) => {
    const answers = [view(), reply(502, { error: 'FPL is updating' }), view()];
    const { world, app, section } = scoutWorld(t, null, { fetch: { [URL_1]: () => answers.shift() } });
    assert.equal(section.text, 'Loading the Scout team...');
    await app.loadScoutTeam();
    world.clock.tick(60_000);
    await app.loadScoutTeam();
    assert.match(section.text, /FPL is updating/);
    assert.ok(section.querySelector('.pitch'));
    section.querySelector('[data-scout-action="reload"]').click();
    await settle();
    assert.doesNotMatch(section.text, /FPL is updating/);
  });

  test('an answer for the league before is not drawn', async (t) => {
    const slow = deferred();
    const { app, section } = scoutWorld(t, null, { fetch: { [URL_1]: () => slow.promise } });
    const loading = app.loadScoutTeam();
    app.scoutTeam = {};
    slow.resolve(view());
    await loading;
    assert.deepEqual(plain(app.scoutTeam), {});
    assert.equal(section.querySelector('.pitch'), null);
  });
});

test('a tap on a player opens his card, with expected points only for the next team', async (t) => {
  const { world, app, section } = scoutWorld(t, view(), { fetch: { '/api/player/*': () => new Promise(() => {}) } });
  const xp = () => world.$$('.player-card-ratings .modal-stat-value')[1].text;
  section.querySelector('[data-scout-action="player"][data-id="3"]').click();
  assert.equal(world.$('#playerModal h3').text, 'S3');
  assert.equal(xp(), '5.0');
  app.scoutTeam.event = 18;
  app.renderScoutTeam();
  section.querySelector('[data-scout-action="player"][data-id="3"]').click();
  assert.equal(xp(), '-');
  await settle();
});

test('drawing again keeps the focus and the scroll of the gameweek chips', (t) => {
  const { world, app, section } = scoutWorld(t, view());
  section.querySelector('.scout-weeks').scrollLeft = 80;
  section.querySelector('[data-scout-action="week"][data-id="17"]').focus();
  app.renderScoutTeam();
  assert.equal(section.querySelector('.scout-weeks').scrollLeft, 80);
  assert.equal(world.document.activeElement, section.querySelector('[data-scout-action="week"][data-id="17"]'));
});
