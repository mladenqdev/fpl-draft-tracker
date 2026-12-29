import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, test } from 'node:test';
import { ANA, LINKED, STANDINGS, claim, freeAgent, livePlayer, liveTeam, team, transactions } from './helpers/app-fixtures.mjs';
import { loadApp, reply, settle } from './helpers/app.mjs';

// One string field at a time carries markup and quotes. It leaks when the
// markup reaches the page as markup, or when its quote closes the attribute it
// was put in: escapeHtml does not escape quotes, so text that is fine between
// tags is not fine inside an attribute.
//
// Numbers take a turn too: the text arrives where a number should be. A render
// method may refuse to work with it, but it must not print it.

const LEGACY = JSON.parse(readFileSync(new URL('../static/legacy/2025-26.json', import.meta.url), 'utf8'));

// No spaces, because some methods show only the first word
const MARKER = `<img/src=x/onerror=1>"'`;

/** The paths of all fields of a type, except those the code branches on */
function fieldsOf(type, value, keep, path = []) {
  if (typeof value === type) return keep.includes(path.at(-1)) ? [] : [path.join('.')];
  if (Array.isArray(value)) return value.flatMap((item) => fieldsOf(type, item, keep, path));
  if (!value || typeof value !== 'object') return [];
  return Object.entries(value).flatMap(([key, item]) => fieldsOf(type, item, keep, [...path, key]));
}

function withMarker(value, field, path = []) {
  if (['string', 'number'].includes(typeof value)) return path.join('.') === field ? MARKER : value;
  if (Array.isArray(value)) return value.map((item) => withMarker(item, field, path));
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, withMarker(item, field, [...path, key])]));
}

const ESCAPED = MARKER.replace('<', '&lt;').replace('>', '&gt;');

function leaks(html) {
  if (/<img\/src/i.test(html)) return true;
  let quote = '';
  let inTag = false;
  for (let i = 0; i < html.length; i++) {
    if (inTag && html.startsWith(ESCAPED, i)) return true;
    const c = html[i];
    if (quote) quote = c === quote ? '' : quote;
    else if (inTag && (c === '"' || c === "'")) quote = c;
    else if (c === '<') inTag = true;
    else if (c === '>') inTag = false;
  }
  return false;
}

const written = (world, selector) => world.$(selector).assigned;
const player = (extra) => ({
  id: 1, player_id: 1, element: 1, code: 5, name: 'N', web_name: 'N', full_name: 'F', team: 'ARS', team_short: 'ARS', team_name: 'Arsenal',
  position: 'MID', pos: 'MID', news: 'News', chance_of_playing: 50, ep_next: 5, minutes: 900, rank: 1, total_points: 3, gameweeks: [], ...extra
});
const entry = (extra) => ({ ...STANDINGS[0], ...extra });
const scoutPlayer = { id: 1, code: 5, web_name: 'N', team: 'ARS', position: 'MID', opponent_label: 'CHE (H)', xp: 5, points: 3, minutes: 90 };
const scoutWeek = {
  event: 19, state: 'done', formation: '4-4-2', xp: 50, points: 40, rank: 1, league_points: 41, league_xp: 41, deadline: '2026-12-30T11:30:00Z',
  by_position: [], xi: [scoutPlayer], bench: [scoutPlayer], managers: [{ manager: 'Ana One', points: 40, xp: 40 }]
};
const link = (app, extra) => (app.fplLink = { entryId: ANA, ...extra });
const MATCH_EVENTS = [
  'goals_scored', 'assists', 'own_goals', 'yellow_cards', 'red_cards', 'saves', 'penalties_saved', 'penalties_missed', 'bps', 'bonus',
  'defensive_contribution'
];
const FIXTURE = { id: 1, home_team_short: 'ARS', away_team_short: 'CHE', kickoff_time: 'x', started: false, home_score: null, away_score: null };

/**
 * [name, data, render(app, data, world) => html, { keep, neverShown }]
 * `keep` lists fields the code branches on, which cannot carry anything else.
 * `neverShown` says that nothing of the data is printed as it came.
 */
const CASES = [
  ['standings', [entry()], (app, data, world) => {
    Object.assign(app, { standingsData: data, monthlyData: [] }).renderStandings();
    return written(world, '#standingsBody');
  }, {}],
  ['monthly', [{ month_name: 'August', month_key: 'k', total_gws: 1, played_gws: 1, winner: entry(), entries: [entry()] }], (app, data, world) => {
    Object.assign(app, { monthlyData: data }).renderMonthly();
    return written(world, '#monthlyContainer');
  }, {}],
  ['monthly error', { error: 'x' }, (app, data, world) => {
    Object.assign(app, { monthlyError: data.error }).renderMonthly();
    return written(world, '#monthlyContainer');
  }, {}],
  ['draft recap', { ...LEGACY.draft, rounds: LEGACY.draft.rounds.slice(0, 1) }, (app, data) => app.buildDraftRecapHtml(data), {}],
  ['transfers summary', LEGACY.transfers, (app, data) => app.buildTransfersSummaryHtml(data), {}],
  ['transfers feed', { managers: LEGACY.transfers.managers, best_pickups: [], worst_drops: [], feed: LEGACY.transfers.best_pickups.map((m) => ({ ...m, accepted: true })) },
    (app, data, world) => {
      Object.assign(app, { transfersData: data }).renderTransfers();
      return written(world, '#transfersContainer');
    }, {}],
  ['season records', LEGACY.story, (app, data) => app.renderRaceRecords(data), {}],
  ['race chart', { ...LEGACY.story, series: LEGACY.story.series }, (app, data, world) => {
    app.mountRaceChart(world.$('#raceCard'), data);
    world.$('.race-plot').clientWidth = 412;
    world.resizeObservers[0].callback();
    const [chart] = app.raceCharts;
    chart.showAt(chart.geom.x(3));
    return written(world, '.race-body') + written(world, '.race-svg') + written(world, '.race-tooltip');
  }, {}],
  ['bench', entry({ worst_gw: 1, gameweeks: [{ gw: 1, bench_points: 2 }] }), (app, data) => app.renderBenchRow(data), {}],
  ['predictions', entry({ starting_xi: [player()], bench: [player()], flagged_bench: [player()] }), (app, data) => app.renderPredictionRow(data), {}],
  ['player list', { players: [player()], owned_by: { 1: { manager: 'Ana One' } } }, (app, data, world) => {
    Object.assign(app, { playerData: data, playerDataFilter: 'all' }).renderPlayerData();
    return written(world, '#playerDataResults');
  }, {}],
  ['players in form', player(), (app, data) => app.renderInFormRow(data, [1]), {}],
  ['fixture difficulty', { rank: 1, team_name: 'Arsenal', avg_difficulty: 2, fixtures: [{ gw: 1, opponent: 'CHE', difficulty: 2 }] }, (app, data) => app.renderFixtureRow(data, [1]), {}],
  ['games', { schedule: [{ date: '2026-12-26', fixtures: [FIXTURE] }] }, (app, data, world) => {
    Object.assign(app, { gamesData: data, selectedGw: 1 }).renderGames();
    return written(world, '#gamesContainer');
  }, {}],
  ['deadlines', { deadlines: { gw: 'x', gw_deadline: 'x', waivers_deadline: 'x' } }, (app, data, world) => {
    Object.assign(app, { gamesData: data }).renderDeadlines();
    return written(world, '#deadlinesContainer');
  }, { neverShown: true }],
  ['match events', { stats: Object.fromEntries(MATCH_EVENTS.map((name) => [name, { home: [{ player_name: 'N', value: 1 }], away: [{ player_name: 'N', value: 2 }] }])) },
    (app, data, world) => {
      app.renderGameStats(world.$('#gamesContainer'), data);
      return written(world, '#gamesContainer');
    }, {}],
  ['score of an opened match', { started: true, home_score: 1, away_score: 2 }, (app, data, world) => {
    Object.assign(app, { gamesData: { schedule: [{ date: 'TBD', fixtures: [{ ...FIXTURE, started: true }] }] }, selectedGw: 1 }).renderGames();
    app.updateGameScore(world.$('.game-row'), data);
    return written(world, '.game-center');
  }, { neverShown: true }],
  ['live team list', [entry()], (app, data, world) => {
    Object.assign(app, { standingsData: data, liveEntryId: ANA }).renderLiveTeamSelector();
    return written(world, '#liveContainer');
  }, {}],
  ['live pitch', liveTeam({ starting_xi: [livePlayer(1)] }), (app, data, world) => {
    app.standingsData = STANDINGS;
    app.renderLiveTeamSelector();
    Object.assign(app, { liveData: data }).renderPitch();
    return written(world, '#livePitchContainer');
  }, { keep: ['position'] }],
  ['live card before the match', livePlayer(1, { fixture_started: false, has_played: false }), (app, data) => app.renderPlayerCard(data), {}],
  ['live player window', livePlayer(1, { news: 'News' }), (app, data) => app.renderPlayerModalContent(data), {}],
  ['player card header', player({ status: 'd' }), (app, data, world) => {
    app.showPlayerModal('<div id="playerCardHeader"></div>');
    app.renderPlayerCardHeader(data);
    return written(world, '#playerCardHeader');
  }, {}],
  ['player card details', {
    position: 'MID', season: { per_game: {} }, fixtures: [{ event: 1, opponent: 'CHE', difficulty: 2 }], recent: [{ event: 1, detail: 'CHE 1-0', minutes: 90, points: 2 }]
  }, (app, data) => app.renderPlayerCardDetails(data), { keep: ['position'] }],
  ['player card error', { error: 'x' }, async (app, data, world) => {
    app.fetchPlayerCard = async () => Promise.reject(new Error(data.error));
    app.openPlayerCard({ player: player({ web_name: data.error }), opener: 'body', choice: {} });
    await settle();
    return written(world, '#playerCardDetails') + written(world, '#playerModalBody');
  }, {}],
  ['Pick team', team('4-4-2', { extra: 'x' }), (app, data, world) => {
    link(app, { team: data, lineup: data.picks.map((p) => p.element), teamError: data.extra, message: { view: 'pick', text: data.extra } });
    return app.renderFplPick(app.fplLink);
  }, { keep: ['pos'] }],
  ['waivers', transactions({ extra: 'x', claims: [claim(freeAgent(1), freeAgent(2))], processed: [{ ...claim(freeAgent(1), freeAgent(2)), accepted: true }] }), (app, data) => {
    link(app, { tx: data, claims: data.claims, txError: data.extra });
    return app.renderFplWaivers(app.fplLink);
  }, { keep: ['mode'] }],
  ['picker, who goes out', { extra: 'x', playerIn: freeAgent(1), squad: [freeAgent(2)] }, (app, data) => {
    link(app, { tx: { mode: 'free_agency', squad: data.squad }, claims: [], picker: { playerIn: data.playerIn, error: data.extra } });
    return app.renderFplPicker(app.fplLink);
  }, { keep: ['pos'] }],
  ['picker, confirm', { playerIn: freeAgent(1), playerOut: freeAgent(2) }, (app, data) => {
    link(app, { tx: { mode: 'free_agency' }, picker: data });
    return app.renderFplPicker(app.fplLink);
  }, {}],
  ['picker list', [freeAgent(1, { status: 'd', news: 'News' })], (app, data, world) => {
    app.leagueId = '1';
    app.standingsData = STANDINGS;
    app.currentLiveSubTab = 'waivers';
    link(app, { tx: transactions(), claims: [], freeAgents: data });
    app.openFplPicker();
    return written(world, '#fplPickerResults');
  }, {}],
  ['connect panel', { error: 'x', input: 'x', authorizeUrl: 'x' }, (app, data) => app.renderFplConnectPanel(data), {}],
  ['connect card', { notice: 'x' }, (app, data, world) => {
    app.currentLiveSubTab = 'pick';
    link(app, { entryId: 102, ...data });
    app.renderFplLink();
    return written(world, '#fplLinkCard');
  }, {}],
  ['account line', { entries: [entry()], status: { expires_in_s: 'x', refresh_count: 'x' } }, (app, data) => {
    app.standingsData = data.entries;
    return app.renderFplAccount({ entryId: ANA, status: data.status });
  }, {}],
  ['Scout, next team', { ...scoutWeek, managers: [{ manager: 'Ana', xp: 1 }] }, (app, data) => {
    app.scoutTeam = { data: { next: data, history: [] } };
    return app.renderScoutSoFar(data) + app.renderScoutWeekCard(app.scoutTeam.data);
  }, { keep: ['position'] }],
  ['Scout, finished gameweek', scoutWeek, (app, data) => {
    app.scoutTeam = { data: { next: null, history: [data] } };
    return app.renderScoutWeekCard(app.scoutTeam.data);
  }, { keep: ['position', 'state'] }],
  ['Scout season', { season: { events: [1], scout_points: 3, managers: [{ manager: 'Ana', points: 1, won: 0, lost: 1, drawn: 0, diff: -2 }] }, history: [] }, (app, data) => app.renderScoutSeason(data), {}],
  ['Scout error', { error: 'x' }, (app, data, world) => {
    app.scoutTeam = data;
    app.toggleScoutTeam(true);
    return written(world, '#scoutTeamSection');
  }, {}],
  ['league chips', [{ id: '1', name: 'One' }, { id: '2', name: 'Two' }], (app, data, world) => {
    world.localStorage.setItem('fpl_recent_leagues', JSON.stringify(data));
    app.renderLeagueChips();
    return written(world, '#leagueChips');
  }, {}],
  ['failed tab', { message: 'x' }, async (app, data, world) => {
    app.fetchFails(data.message);
    app.leagueId = '1';
    await app.loadBenchData();
    return written(world, '#benchStatsContainer');
  }, {}],
  ['failed games', { message: 'x' }, async (app, data, world) => {
    app.fetchFails(data.message);
    await app.loadGamesData();
    return written(world, '#gamesContainer');
  }, {}],
  ['failed live team', { message: 'x' }, async (app, data, world) => {
    app.fetchFails(data.message);
    Object.assign(app, { standingsData: STANDINGS, leagueId: '1', liveEntryId: ANA });
    app.renderLiveTeamSelector();
    await app.loadLiveData();
    return written(world, '#livePitchContainer');
  }, {}],
  ['failed season recap', { message: 'x' }, async (app, data, world) => {
    app.fetchFails(data.message);
    await app.openLegacySeason({ season: 's', data: '/x', podium: [] });
    return written(world, '#legacyContainer');
  }, {}]
];

// Text escaped a second time shows its entities to the user: O'Nien would
// read O&#39;Nien
const escapedTwice = (html) => /&amp;(lt|gt|quot|#39|amp);/.test(html);

async function leakingFields(t, [, data, render, { keep = [] }], type = 'string') {
  const found = [];
  const twice = [];
  let drawn = false;
  for (const field of new Set(fieldsOf(type, data, keep))) {
    let failure = null;
    const world = loadApp(t, { storage: LINKED, fetch: () => (failure ? Promise.reject(failure) : reply(500, {})) });
    const app = world.app({ fetchFails: (message) => (failure = new Error(message)) });
    let html;
    try {
      html = await render(app, withMarker(data, field), world);
    } catch (error) {
      if (type === 'number') continue;
      throw error;
    }
    drawn ||= /img\/src/i.test(html);
    if (leaks(html)) found.push(field);
    if (escapedTwice(html)) twice.push(field);
  }
  return { found: found.sort(), twice: twice.sort(), drawn };
}

describe('the check itself', () => {
  test('finds markup, a quote inside an attribute, and nothing in safe output', () => {
    assert.equal(leaks(`<p>${MARKER}</p>`), true);
    assert.equal(leaks(`<p title="${ESCAPED}">x</p>`), true);
    assert.equal(leaks(`<p title="${ESCAPED.replace('"', '&quot;')}">${ESCAPED}</p>`), false);
  });

  test('finds text that was escaped twice, and not text escaped once', () => {
    assert.equal(escapedTwice('<p>O&amp;#39;Nien</p>'), true);
    assert.equal(escapedTwice('<p title="a &amp;quot;b">x</p>'), true);
    assert.equal(escapedTwice('<p title="Smith &amp; &quot;Sons&quot;">O&#39;Nien &lt;b&gt;</p>'), false);
  });
});

test('attribute values have both kinds of quotes escaped, and nothing twice', (t) => {
  const app = loadApp(t).app();
  assert.equal(app.escapeAttr(`<a> & "b" 'c'`), '&lt;a&gt; &amp; &quot;b&quot; &#39;c&#39;');
  assert.deepEqual([null, undefined, 0, ''].map((value) => app.escapeAttr(value)), ['', '', '0', '']);
});

describe('data that looks like markup stays text', () => {
  for (const item of CASES) {
    const [name, , , { neverShown = false }] = item;
    test(name, async (t) => {
      const { found, twice, drawn } = await leakingFields(t, item);
      assert.deepEqual(found, []);
      assert.deepEqual(twice, [], 'fields escaped twice');
      assert.equal(drawn, !neverShown, 'whether any of the fields was drawn at all');
      assert.deepEqual((await leakingFields(t, item, 'number')).found, [], 'fields that should be numbers');
    });
  }
});

describe('ordinary names look the way they are written', () => {
  for (const name of ["O'Nien", 'Kadıoğlu', 'Ødegaard', 'Smith & "Sons"']) {
    test(name, (t) => {
      const world = loadApp(t);
      const app = world.app();
      const host = world.document.createElement('div');
      const draw = (html) => ((host.innerHTML = html), host);
      const named = player({ name, web_name: name, full_name: name, news: name });

      assert.equal(draw(app.renderPlayerChip(named)).querySelector('.chip-name').text, name);
      assert.equal(host.querySelector('.injury-flag').getAttribute('title'), name);
      assert.equal(host.querySelector('.player-chip').dataset.cardName, name);
      assert.equal(draw(app.renderPlayerDataRow(named)).querySelector('.injury-flag').getAttribute('title'), name);
      assert.equal(host.querySelector('.ep-player-name').text.trim().replace(/\s*⚠️$/u, ''), name);
      assert.equal(draw(app.renderPlayerCard(livePlayer(1, { name }))).querySelector('.player-name-tag').text, name);
      app.renderGameStats(host, { stats: { goals_scored: { home: [{ player_name: name, value: 2 }] }, saves: { away: [{ player_name: name, value: 3 }] } } });
      assert.deepEqual([host.querySelector('.stat-home').text, host.querySelectorAll('.stat-away')[1].text], [`${name} ×2`, `${name} (3)`]);

      world.localStorage.setItem('fpl_recent_leagues', JSON.stringify([{ id: '1', name }, { id: name, name: 'Odd id' }]));
      app.renderLeagueChips();
      assert.equal(world.$$('.league-chip')[0].text, `${name}×`);
      assert.equal(world.$$('.league-chip')[1].dataset.leagueId, name);
    });
  }
});
