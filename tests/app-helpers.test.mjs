import assert from 'node:assert/strict';
import { existsSync, readdirSync } from 'node:fs';
import { describe, test } from 'node:test';
import { livePlayer } from './helpers/app-fixtures.mjs';
import { loadApp, plain, squash } from './helpers/app.mjs';

const helper = (t, fields) => loadApp(t).app(fields);

describe('texts', () => {
  test('cash has a sign and Serbian thousands, and a dash for nothing', (t) => {
    const app = helper(t);
    assert.deepEqual([3500, -12000, 1000000, 500, 0, null, undefined].map((n) => app.formatCash(n)), [
      '+3.500', '−12.000', '+1.000.000', '+500', '–', '–', '–'
    ]);
    assert.deepEqual([1, -1, 0, null].map((n) => app.cashClass(n)), ['pos', 'neg', 'zero', 'zero']);
  });

  test('gameweeks next to each other become ranges', (t) => {
    const app = helper(t);
    assert.equal(app.formatGameweeks([3, 5, 6, 7]), '3, 5-7');
    assert.equal(app.formatGameweeks([1, 2, 4, 6, 7]), '1-2, 4, 6-7');
    assert.equal(app.formatGameweeks([9]), '9');
    assert.equal(app.formatGameweeks([]), '');
  });

  test('ordinals know the teens', (t) => {
    const app = helper(t);
    assert.deepEqual([1, 2, 3, 4, 10, 11, 12, 13, 21, 22, 23, 101, 111].map((n) => app.formatOrdinal(n)), [
      '1st', '2nd', '3rd', '4th', '10th', '11th', '12th', '13th', '21st', '22nd', '23rd', '101st', '111th'
    ]);
  });

  test('a deadline is shown in the time zone of the device', (t) => {
    const app = helper(t);
    assert.equal(squash(app.formatFplTime('2026-12-26T18:30:00Z')), 'Sat, Dec 26, 06:30 PM');
    process.env.TZ = 'Europe/Belgrade';
    t.after(() => (process.env.TZ = 'UTC'));
    assert.equal(squash(app.formatFplTime('2026-12-26T18:30:00Z')), 'Sat, Dec 26, 07:30 PM');
  });

  test('a manager is called by the first name, capitalised and escaped', (t) => {
    const app = helper(t);
    assert.equal(app.getManagerFirstName('ana one'), 'Ana');
    assert.equal(app.getManagerFirstName('Boris'), 'Boris');
    assert.equal(app.getManagerFirstName('<b> x'), '&lt;b&gt;');
    assert.equal(app.getManagerFirstName(null), '');
  });

  test('names are compared without accents and case', (t) => {
    const app = helper(t);
    const names = { 'Ødegaard': 'odegaard', 'Joško Gvardiol': 'josko gvardiol', 'Đorđe': 'dorde', 'Łukasz': 'lukasz', 'Groß': 'gross', 'Guðmundsson': 'gudmundsson', 'Kudłæ': 'kudlae', 'Yıldız': 'yildiz' };
    for (const [name, plainName] of Object.entries(names)) assert.equal(app.normalizeName(name), plainName);
    assert.equal(app.normalizeName(undefined), '');
  });

  test('player news falls back to the status and the chance', (t) => {
    const app = helper(t);
    assert.equal(app.getFplNews({ status: 'a', news: '' }), '');
    assert.equal(app.getFplNews({ status: 'i', news: 'Knee', chance: 25 }), 'Knee');
    assert.equal(app.getFplNews({ status: 'a', news: 'Back in training' }), 'Back in training');
    assert.equal(app.getFplNews({ status: 'd', chance: 75 }), 'Doubtful 75%');
    assert.equal(app.getFplNews({ status: 'i', chance: 0 }), 'Injured 0%');
    assert.equal(app.getFplNews({ status: 's', chance: null }), 'Suspended');
    assert.equal(app.getFplNews({ status: 'n' }), 'Not available');
    assert.equal(app.getFplNews({ status: 'u' }), 'Unavailable');
  });

  test('ranks, movement and fixture difficulty have their marks', (t) => {
    const app = helper(t);
    assert.deepEqual([1, 3, 4].map((n) => app.rankClass(n)), ['rank-1', 'rank-3', '']);
    assert.deepEqual(['up', 'down', 'same', undefined].map((m) => app.getMovementIcon(m)), ['▲', '▼', '–', '–']);
    assert.deepEqual([1, 2, 3, 4, 5].map((d) => app.getDifficultyClass(d)), ['fdr-easy', 'fdr-easy', 'fdr-medium', 'fdr-hard', 'fdr-very-hard']);
  });

  test('escaping covers markup, and nothing in means nothing out', (t) => {
    const app = helper(t);
    assert.equal(app.escapeHtml('<b>&</b>'), '&lt;b&gt;&amp;&lt;/b&gt;');
    assert.equal(app.escapeHtml(null), '');
    assert.equal(app.escapeHtml(undefined), '');
  });
});

describe('shirts and photos', () => {
  test('the shirt file is named by team, with one for goalkeepers', (t) => {
    const app = helper(t);
    assert.equal(app.getJerseyPath('ARS', 'MID'), '/static/jerseys/ARS.webp');
    assert.equal(app.getJerseyPath('ARS', 'GK'), '/static/jerseys/ARS-gk.webp');
    assert.equal(app.getJerseyPath('LEE', 'DEF'), '/static/jerseys/LEE.png');
    assert.equal(app.getJerseyPath('LEE', 'GK'), '/static/jerseys/LEE-gk.webp');
    assert.equal(app.getJerseyPath('', 'DEF'), null);
  });

  test('every team with a badge has both shirts on disk', (t) => {
    const app = helper(t);
    const root = new URL('..', import.meta.url);
    const teams = readdirSync(new URL('static/badges/', root)).filter((f) => /^[A-Z]{3}\.svg$/.test(f)).map((f) => f.slice(0, 3));
    assert.ok(teams.length >= 20);
    const missing = teams
      .flatMap((team) => [app.getJerseyPath(team, 'GK'), app.getJerseyPath(team, 'DEF')])
      .filter((path) => !existsSync(new URL(path.slice(1), root)));
    assert.deepEqual(missing, []);
  });

  test('a photo has the shirt behind it, and only a real code makes one', (t) => {
    const app = helper(t);
    const big = app.renderPlayerPhoto(123, '<i>shirt</i>');
    assert.match(big, /photos\/players\/110x140\/123\.png/);
    assert.ok(big.endsWith('<i>shirt</i>'));
    assert.match(app.renderPlayerPhoto(123, '', true), /40x40\/123\.png/);
    for (const code of [null, undefined, '123', '"><script>', 1.5]) assert.equal(app.renderPlayerPhoto(code, 'shirt'), 'shirt');
  });

  test('a photo that failed once is removed and not asked for again', (t) => {
    const world = loadApp(t);
    const app = world.app();
    const host = world.document.createElement('div');
    host.innerHTML = app.renderPlayerPhoto(123, '<i>shirt</i>');
    app.playerPhotoFailed(host.querySelector('img'));
    assert.equal(host.innerHTML, '<i>shirt</i>');
    assert.equal(app.renderPlayerPhoto(123, 'shirt'), 'shirt');
    assert.match(app.renderPlayerPhoto(124, 'shirt'), /124\.png/);
  });

  test('a shirt in Pick team ignores anything that is not a short team name', (t) => {
    const app = helper(t);
    assert.match(app.renderFplJersey({ team_short: 'CHE', pos: 'GKP' }), /CHE-gk\.webp/);
    assert.match(app.renderFplJersey({ team_short: '"><img>', pos: 'MID' }), /^\s*<svg/);
  });
});

describe('ways into the player card', () => {
  test('carry the reference and the player, safe inside attributes', (t) => {
    const world = loadApp(t);
    const host = world.document.createElement('div');
    const name = `O'Brien "<x>" & co`;
    host.innerHTML = `<div ${world.app().playerCardAttrs('code:5', { code: 5, name, position: 'GK', team: undefined })}></div>`;
    const el = host.firstElementChild;
    assert.deepEqual({ ...el.dataset }, { cardRef: 'code:5', cardCode: '5', cardName: name, cardPos: 'GK', cardTeam: '' });
    assert.deepEqual([el.getAttribute('role'), el.getAttribute('tabindex')], ['button', '0']);
  });
});

describe('binary keys', () => {
  test('a push key is decoded from base64url with or without padding', (t) => {
    const app = helper(t);
    assert.deepEqual([...app.urlBase64ToUint8Array('-_8')], [251, 255]);
    assert.deepEqual([...app.urlBase64ToUint8Array('AQID')], [1, 2, 3]);
    assert.deepEqual([...app.urlBase64ToUint8Array('AQ')], [1]);
    const key = [4, ...Array.from({ length: 64 }, (_, i) => (i * 37) % 256)];
    assert.deepEqual([...app.urlBase64ToUint8Array(Buffer.from(key).toString('base64url'))], key);
  });
});

describe('the player list', () => {
  const player = (id, extra) => ({
    id, code: id, name: `P${id}`, full_name: `Full ${id}`, team: 'ARS', position: 'MID', minutes: 1500, ep_next: 2, chance_of_playing: null, news: '', ...extra
  });

  test('sorts by the chosen figure, highest first, but goals conceded lowest first', (t) => {
    const app = helper(t);
    const by = (field) => [player(1, { [field]: 1 }), player(2, { [field]: 3 }), player(3, { [field]: 2 })];
    const order = (sort, field) => app.sortPlayers(by(field), sort).map((p) => p.id).join('');
    assert.equal(order('ep_next', 'ep_next'), '231');
    assert.equal(order('xA_per_90', 'expected_assists_per_90'), '231');
    assert.equal(order('xG_per_90', 'expected_goals_per_90'), '231');
    assert.equal(order('xGI_per_90', 'expected_goal_involvements_per_90'), '231');
    assert.equal(order('def_per_90', 'defensive_contributions_per_90'), '231');
    assert.equal(order('minutes', 'minutes'), '231');
    assert.equal(order('xGC_per_90', 'expected_goals_conceded_per_90'), '132');
    assert.equal(order('unknown', 'minutes'), '123');
  });

  test('sorting leaves the cached list alone and counts a missing figure as zero', (t) => {
    const app = helper(t);
    const list = [player(1, {}), player(2, { expected_goals_per_90: 0.4 })];
    assert.deepEqual(plain(app.sortPlayers(list, 'xG_per_90')).map((p) => p.id), [2, 1]);
    assert.deepEqual(list.map((p) => p.id), [1, 2]);
  });

  const PLAYERS = [
    player(1, { name: 'Saka', full_name: 'Bukayo Saka', ep_next: 6, expected_goals_per_90: 0.4 }),
    player(2, { name: 'Raya', full_name: 'David Raya', position: 'GK', ep_next: 4, minutes: 1620 }),
    player(3, { name: 'Palmer', full_name: 'Cole Palmer', team: 'CHE', ep_next: 5, minutes: 300, expected_goals_per_90: 0.9 }),
    player(4, { name: 'Isak', full_name: 'Alexander Isak', team: 'LIV', position: 'FWD', ep_next: 3, chance_of_playing: 25, news: 'Knock' })
  ];
  const list = (t, fields = {}) => {
    const world = loadApp(t);
    const app = world.app({
      leagueId: '1',
      playerData: { current_gw: 18, next_gw: 19, players: PLAYERS, owned_player_ids: [1], owned_by: { 1: { manager: 'Ana One' } } },
      ...fields
    });
    const names = () => {
      app.renderPlayerData();
      return world.$$('.ep-player-name').map((n) => n.text.replace(' ⚠️', ''));
    };
    return { world, app, names };
  };

  test('shows free players at first, everybody with the owner on request', (t) => {
    const { world, app, names } = list(t);
    assert.deepEqual(names(), ['Palmer', 'Raya', 'Isak']);
    app.switchPlayerDataFilter('all');
    assert.deepEqual(names(), ['Saka', 'Palmer', 'Raya', 'Isak']);
    assert.deepEqual(world.$$('.owned-chip').map((c) => c.text), ['Owned by Ana One']);
    assert.deepEqual(world.$$('.player-data-filter-tab').filter((x) => x.classList.contains('active')).map((x) => x.dataset.filter), ['all']);
  });

  test('without a league it asks for one instead of calling everybody free', (t) => {
    const { world, app, names } = list(t, { leagueId: null });
    names();
    assert.match(world.$('#playerDataResults').text, /Please load a league first/);
    app.switchPlayerDataFilter('all');
    app.switchPlayerDataFilter('available');
    assert.match(world.$('#playerDataResults').text, /Please load a league first/);
  });

  test('figures per 90 leave out those who played less than 60% of the minutes', (t) => {
    const { world, names } = list(t, { playerSortBy: 'xG_per_90', playerDataFilter: 'all' });
    // Palmer has the best figure from 300 of 1620 minutes
    assert.deepEqual(names(), ['Saka', 'Raya', 'Isak']);
    assert.equal(world.$('.ep-points').text, '0.40');
  });

  test('a row shows the figure the list is sorted by', (t) => {
    const app = helper(t);
    const figures = {
      ep_next: 6.5, minutes: 1500, expected_assists_per_90: 0.111, expected_goals_per_90: 0.222,
      expected_goal_involvements_per_90: 0.333, expected_goals_conceded_per_90: 1.444, defensive_contributions_per_90: 9.555
    };
    const shown = (sort, extra) => app.renderPlayerDataRow(player(1, extra), 1, sort).match(/ep-points">([^<]*)</)[1];
    const sorts = ['ep_next', 'minutes', 'xA_per_90', 'xG_per_90', 'xGI_per_90', 'xGC_per_90', 'def_per_90'];
    assert.deepEqual(sorts.map((sort) => shown(sort, figures)), ['6.5', '1500', '0.11', '0.22', '0.33', '1.44', '9.55']);
    assert.equal(shown('xG_per_90', {}), '0.00');
  });

  test('a doubtful player has a warning with the news, or just "Doubt"', (t) => {
    const app = helper(t);
    const flag = (extra) => app.renderPlayerDataRow(player(1, extra)).match(/injury-flag" title="([^"]*)"/)?.[1];
    assert.equal(flag({ chance_of_playing: 75, news: 'Knock' }), 'Knock');
    assert.equal(flag({ chance_of_playing: 0 }), 'Doubt');
    assert.equal(flag({ chance_of_playing: 100 }), undefined);
    assert.equal(flag({ chance_of_playing: null }), undefined);
  });

  test('searches the short name, the full name and the team', (t) => {
    const { app, names } = list(t, { playerDataFilter: 'all' });
    const search = (text) => {
      app.playerSearch.value = text;
      return names();
    };
    assert.deepEqual(search(' pal '), ['Palmer']);
    assert.deepEqual(search('DAVID'), ['Raya']);
    assert.deepEqual(search('ars'), ['Saka', 'Raya']);
    assert.deepEqual(search('zzz'), []);
  });

  test('a search result has no rank, the list has, with the first two marked', (t) => {
    const { world, app } = list(t);
    app.renderPlayerData();
    assert.deepEqual(world.$$('.ep-rank').map((r) => r.text), ['1', '2', '3']);
    assert.equal(world.$$('.ep-high').length, 2);
    app.playerSearch.value = 'raya';
    app.renderPlayerData();
    assert.equal(world.$$('.ep-rank').length, 0);
  });

  test('stops at twenty', (t) => {
    const many = Array.from({ length: 50 }, (_, i) => player(i + 1));
    assert.equal(list(t, { playerData: { players: many } }).names().length, 20);
  });

  test('the title names the positions and the figure', (t) => {
    const { world, app } = list(t);
    app.updatePlayerDataTitle();
    assert.deepEqual([world.$('#playerDataTitle').text, world.$('#playerDataSubtitle').text], ['by Predicted Points', 'for next GW']);
    app.playerPositionFilters = ['DEF', 'MID'];
    app.playerSortBy = 'xGI_per_90';
    app.updatePlayerDataTitle();
    assert.deepEqual([world.$('#playerDataTitle').text, world.$('#playerDataSubtitle').text], ['DEF/MID by xGI/90', '']);
  });

  test('the filter window applies positions and sorting on Done', (t) => {
    const { world, app } = list(t, { playerDataFilter: 'all' });
    app.showFiltersModal();
    assert.equal(world.$('#filtersModal').style.display, 'flex');
    assert.equal(world.$('#sortBySelect').value, 'ep_next');
    app.tempPlayerPositionFilters = ['GK', 'DEF', 'FWD'];
    app.tempPlayerSortBy = 'minutes';
    app.applyFilters();
    assert.deepEqual(world.$$('.ep-player-name').map((n) => n.text), ['Raya', 'Isak ⚠️']);
    assert.equal(world.$('#filtersModal').style.display, 'none');
    app.showFiltersModal();
    assert.deepEqual(world.$$('.position-filter-checkbox').map((box) => box.checked), [true, true, false, true]);
  });

  test('positions ticked but not confirmed do not filter the list', (t) => {
    const { world, app, names } = list(t, { playerDataFilter: 'all' });
    app.showFiltersModal();
    for (const box of world.$$('.position-filter-checkbox')) box.checked = box.value === 'GK';
    app.tempPlayerPositionFilters = ['GK'];
    app.closeFiltersModal();
    assert.deepEqual(names(), ['Saka', 'Palmer', 'Raya', 'Isak']);
    assert.equal(world.$('#playerDataTitle').text, 'Player Data');
    app.updatePlayerDataTitle();
    assert.equal(world.$('#playerDataTitle').text, 'by Predicted Points');
    app.showFiltersModal();
    assert.ok(world.$$('.position-filter-checkbox').every((box) => box.checked));
  });

  test('changing the list while it is loading or failed keeps the spinner or the error', (t) => {
    const { world, app } = list(t, { playerData: null });
    world.$('#playerDataResults').innerHTML = '<p>Failed</p>';
    app.switchPlayerDataFilter('all');
    assert.equal(world.$('#playerDataResults').text, 'Failed');
  });

  test('so does Done in the filters, which still apply once the list is there', (t) => {
    const { world, app, names } = list(t, { playerData: null, playerDataFilter: 'all' });
    world.$('#playerDataResults').innerHTML = '<p>Failed</p> <button>Try again</button>';
    app.showFiltersModal();
    app.tempPlayerPositionFilters = ['GK'];
    app.applyFilters();
    assert.equal(world.$('#playerDataResults').text, 'Failed Try again');
    assert.equal(world.$('#filtersModal').style.display, 'none');
    app.playerData = { current_gw: 18, next_gw: 19, players: PLAYERS };
    assert.deepEqual(names(), ['Raya']);
  });
});

test('a live card and the Pick team card use the same photo and shirt', (t) => {
  const app = helper(t);
  const live = app.renderPlayerCard(livePlayer(1, { team: 'CHE', code: 9 }));
  const pick = app.renderFplJersey({ team_short: 'CHE', pos: 'MID', code: 9 });
  for (const html of [live, pick]) {
    assert.match(html, /110x140\/9\.png/);
    assert.match(html, /jerseys\/CHE\.webp/);
  }
});
