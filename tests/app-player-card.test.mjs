import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { ANA, LINKED, STANDINGS, freeAgent, transactions } from './helpers/app-fixtures.mjs';
import { deferred, loadApp, plain, reply, settle } from './helpers/app.mjs';

const SEASON = {
  appearances: 10, starts: 9, team_games: 18, minutes: 810, minutes_per_game: 81, points: 55, goals: 4, assists: 3,
  clean_sheets: 2, defcon: 60, defcon_target: 12, defcon_hits: 5, xg: 3.456, xa: 1.2, xgi: 4.656, xgc: 9.1, saves: 30,
  per_game: { points: 5.5, defcon: 6, xg: 0.3456, xa: 0.12, xgi: 0.4656, xgc: 0.91, saves: 3 }
};
const cardData = (extra = {}) => ({
  id: 7, code: 7007, web_name: 'Saka', full_name: 'Bukayo Saka', position: 'MID', team: 'ARS', team_name: 'Arsenal',
  status: 'a', news: '', chance_of_playing: null, form: 6.25, ep_next: '5.5',
  fixtures: [
    { event: 19, opponent: 'CHE', is_home: true, difficulty: 4 },
    { event: 20, opponent: 'HUL', is_home: false, difficulty: 2 }
  ],
  season: SEASON,
  recent: [
    { event: 18, detail: 'LIV (A) 1-1', minutes: 90, points: 1 },
    { event: 17, detail: 'BOU (H) 2-0', minutes: 77, points: 9 },
    { event: 16, detail: 'EVE (A) 0-0', minutes: 0, points: 0 }
  ],
  ...extra
});

describe('fetching a card', () => {
  test('asks by Draft id when there is one, by the permanent code otherwise', async (t) => {
    const { app, requests } = cardWorld(t, { '/api/player/*': cardData() });
    await app.fetchPlayerCard({ id: 7, code: 7007 });
    await app.fetchPlayerCard({ id: null, code: 7007 });
    assert.deepEqual(requests.map((r) => r.url), ['/api/player/7/card', '/api/player/by-code/7007/card']);
  });

  test('asks once per player, also while the first answer is on its way', async (t) => {
    const { app, requests } = cardWorld(t, { '/api/player/*': cardData() });
    await Promise.all([app.fetchPlayerCard({ id: 7 }), app.fetchPlayerCard({ id: 7 })]);
    await app.fetchPlayerCard({ id: 7 });
    await app.fetchPlayerCard({ id: 8 });
    assert.deepEqual(requests.map((r) => r.url), ['/api/player/7/card', '/api/player/8/card']);
  });

  test('does not remember a failure', async (t) => {
    const answers = [reply(503, { error: 'FPL is updating' }), cardData()];
    const { app } = cardWorld(t, { '/api/player/*': () => answers.shift() });
    await assert.rejects(app.fetchPlayerCard({ id: 7 }), { message: 'FPL is updating' });
    assert.equal((await app.fetchPlayerCard({ id: 7 })).web_name, 'Saka');
  });

  test('has a message of its own when the server gives none', async (t) => {
    const answers = [reply(502, '<html>'), reply(200, 'broken'), Promise.reject(new Error('offline'))];
    answers[2].catch(() => {});
    const { app } = cardWorld(t, { '/api/player/*': () => answers.shift() });
    for (let i = 0; i < 3; i++) await assert.rejects(app.fetchPlayerCard({ id: 7 }), { message: 'Could not load this player' });
  });
});

function cardWorld(t, fetch = {}, options = {}) {
  const world = loadApp(t, { fetch, ...options });
  const app = world.app();
  app.setupPlayerModal();
  app.setupPlayerCardLinks();
  return { world, app, requests: world.requests, modal: world.$('#playerModal') };
}

/** Something on the page that opens a card, as the lists make it */
function addLink(world, app, ref, player) {
  const host = world.$('#playerDataResults');
  host.innerHTML += `<div ${app.playerCardAttrs(ref, player)}>row</div>`;
  return host.elements.at(-1);
}
const SAKA = { code: 7007, name: 'Saka', position: 'MID', team: 'ARS' };

describe('opening a card', () => {
  test('from a list shows the name at once and the details when they come', async (t) => {
    const answer = deferred();
    const { world, app, modal } = cardWorld(t, { '/api/player/7/card': () => answer.promise });
    addLink(world, app, 'id:7', SAKA).click();
    assert.equal(modal.classList.contains('hidden'), false);
    assert.equal(modal.querySelector('h3').text, 'Saka');
    assert.equal(world.$('#playerCardDetails').text, 'Loading player...');
    assert.equal(modal.querySelector('.player-card-footer'), null);
    answer.resolve(cardData());
    await settle();
    assert.equal(modal.querySelector('h3').text, 'Bukayo Saka');
    assert.match(world.$('#playerCardDetails').text, /Next fixtures/);
  });

  test('from a list that only knows the code asks by code', async (t) => {
    const { world, app, requests } = cardWorld(t, { '/api/player/*': cardData() });
    addLink(world, app, 'code:7007', SAKA).click();
    await settle();
    assert.deepEqual(requests.map((r) => r.url), ['/api/player/by-code/7007/card']);
  });

  test('works with Enter and Space, not with other keys', async (t) => {
    const { world, app, modal } = cardWorld(t, { '/api/player/*': cardData() });
    const link = addLink(world, app, 'id:7', SAKA);
    assert.equal(link.fire('keydown', { key: 'a' }).defaultPrevented, false);
    assert.equal(modal.classList.contains('hidden'), true);
    assert.equal(link.fire('keydown', { key: ' ' }).defaultPrevented, true);
    assert.equal(modal.classList.contains('hidden'), false);
    app.closePlayerModal();
    link.fire('keydown', { key: 'Enter' });
    assert.equal(modal.classList.contains('hidden'), false);
    await settle();
  });

  test('a late answer for the first player does not replace the second', async (t) => {
    const slow = deferred();
    const { world, app, modal } = cardWorld(t, {
      '/api/player/7/card': () => slow.promise,
      '/api/player/8/card': cardData({ id: 8, full_name: 'Second Player' })
    });
    addLink(world, app, 'id:7', SAKA).click();
    addLink(world, app, 'id:8', { ...SAKA, name: 'Second' }).click();
    await settle();
    slow.resolve(cardData());
    await settle();
    assert.equal(modal.querySelector('h3').text, 'Second Player');
  });

  test('a late failure of the first player does not show on the second', async (t) => {
    const slow = deferred();
    const { world, app } = cardWorld(t, { '/api/player/7/card': () => slow.promise, '/api/player/8/card': cardData() });
    app.openPlayerCard({ player: { id: 7, web_name: 'A' }, opener: 'body' });
    app.openPlayerCard({ player: { id: 8, web_name: 'B' }, opener: 'body' });
    await settle();
    slow.resolve(reply(500, { error: 'too late' }));
    await settle();
    assert.doesNotMatch(world.$('#playerCardDetails').text, /too late/);
  });

  test('a failure can be tried again from the card', async (t) => {
    const answers = [reply(503, { error: 'FPL is updating' }), cardData()];
    const { world, app } = cardWorld(t, { '/api/player/7/card': () => answers.shift() });
    app.openPlayerCard({ player: { id: 7, web_name: 'Saka' }, opener: 'body' });
    await settle();
    assert.equal(world.$('#playerCardDetails').text, 'FPL is updating Try again');
    world.$('[data-card-action="retry"]').click();
    await settle();
    assert.match(world.$('#playerCardDetails').text, /Next fixtures/);
  });
});

describe('closing a card', () => {
  const opened = async (t) => {
    const made = cardWorld(t, { '/api/player/*': cardData() });
    made.link = addLink(made.world, made.app, 'id:7', SAKA);
    made.link.click();
    await settle();
    return made;
  };

  test('works with the cross, the backdrop and Escape', async (t) => {
    for (const close of [
      (world) => world.$('.player-modal-close').click(),
      (world) => world.$('.player-modal-backdrop').click(),
      (world) => world.$('body').fire('keydown', { key: 'Escape' })
    ]) {
      const { world, modal } = await opened(t);
      close(world);
      assert.equal(modal.classList.contains('hidden'), true);
      assert.equal(world.document.documentElement.classList.contains('player-modal-open'), false);
    }
  });

  test('gives focus back to the row it was opened from, even when the list was drawn again', async (t) => {
    const { world, app, link } = await opened(t);
    const host = world.$('#playerDataResults');
    host.innerHTML = host.innerHTML;
    app.closePlayerModal();
    assert.notEqual(world.document.activeElement, link);
    assert.equal(world.document.activeElement.dataset.cardRef, 'id:7');
  });

  test('of two rows with the same player the one that was tapped gets the focus back', async (t) => {
    const { world, app } = cardWorld(t, { '/api/player/*': cardData() });
    world.$('#playerDataResults').innerHTML = `<div ${app.playerCardAttrs('id:7', SAKA)}>1</div><div ${app.playerCardAttrs('id:7', SAKA)}>2</div>`;
    const second = world.$$('#playerDataResults [data-card-ref]')[1];
    second.click();
    await settle();
    app.closePlayerModal();
    assert.equal(world.document.activeElement, second);
  });

  test('a list drawn again is searched in its own tab only', async (t) => {
    const { world, app } = cardWorld(t, { '/api/player/*': cardData() });
    world.$('#playerDataResults').innerHTML = `<div ${app.playerCardAttrs('id:7', SAKA)}>hidden tab</div>`;
    const list = world.$('#transfersContainer');
    list.innerHTML = `<div ${app.playerCardAttrs('id:7', SAKA)}>open tab</div>`;
    list.firstElementChild.click();
    await settle();
    list.innerHTML = list.innerHTML;
    app.closePlayerModal();
    assert.equal(world.document.activeElement, list.firstElementChild);
  });

  test('Tab stays inside the window', async (t) => {
    const { world, app, modal } = await opened(t);
    app.showPlayerModal('<button id="a">a</button><button id="b">b</button>');
    const buttons = modal.querySelectorAll('button');
    const [first, last] = [buttons[0], buttons.at(-1)];
    last.focus();
    assert.equal(last.fire('keydown', { key: 'Tab', shiftKey: false }).defaultPrevented, true);
    assert.equal(world.document.activeElement, first);
    first.fire('keydown', { key: 'Tab', shiftKey: true });
    assert.equal(world.document.activeElement, last);
    buttons[1].focus();
    assert.equal(buttons[1].fire('keydown', { key: 'Tab', shiftKey: false }).defaultPrevented, false);
  });
});

describe('a card opened from the waiver picker', () => {
  const picker = (t) => {
    const { world, app, modal } = cardWorld(t, { '/api/player/*': cardData() }, { storage: LINKED });
    Object.assign(app, { leagueId: '1', standingsData: STANDINGS, currentLiveSubTab: 'waivers' });
    app.fplLink = {
      entryId: ANA,
      tx: transactions(),
      claims: [],
      freeAgents: [freeAgent(7, { web_name: 'Keeper', pos: 'GKP', chance: 50, status: 'd' })],
      picker: { pos: 'ALL', sort: 'form', query: '', shown: 30 }
    };
    app.setupFplLink();
    app.renderFplLink();
    world.$('#fplPickerResults [data-id="7"]').click();
    return { world, app, modal };
  };

  test('can choose the player, which moves the picker on', async (t) => {
    const { app, modal } = picker(t);
    const choose = modal.querySelector('[data-card-action="choose"]');
    assert.equal(choose.text, 'Choose Keeper');
    assert.equal(modal.querySelector('.modal-player-news').text, 'Doubtful 50%');
    assert.match(modal.querySelector('.modal-player-meta').text, /^GK · CHE$/);
    choose.click();
    assert.equal(app.fplLink.picker.playerIn.element, 7);
    assert.equal(modal.classList.contains('hidden'), true);
    await settle();
  });

  test('choosing does nothing when the account or the picker changed behind it', async (t) => {
    const changes = [
      (app) => (app.fplLink = { entryId: ANA }),
      (app) => (app.fplLink.picker = { ...app.fplLink.picker })
    ];
    for (const change of changes) {
      const { app, modal } = picker(t);
      change(app);
      modal.querySelector('[data-card-action="choose"]').click();
      assert.equal(app.fplLink.picker?.playerIn, undefined);
      await settle();
    }
  });

  test('has no choose button once the player is picked', async (t) => {
    const { world, app, modal } = picker(t);
    app.choosePlayerCard();
    world.$('.fpl-picked').click();
    assert.equal(modal.querySelector('h3').text, 'Free Agent 7');
    assert.equal(modal.querySelector('[data-card-action="choose"]'), null);
    await settle();
  });
});

describe('what a card says', () => {
  const details = (t, extra) => {
    const world = loadApp(t);
    const host = world.document.createElement('div');
    host.innerHTML = world.app().renderPlayerCardDetails(cardData(extra));
    const rows = host
      .querySelectorAll('.player-card-stats')
      .map((row) => row.elements.map((tile) => tile.elements.map((e) => e.text).join(' | ')));
    return { host, rows };
  };

  test('the header rounds form and expected points and shows a dash for none', (t) => {
    const { world, app } = cardWorld(t, { '/api/player/*': () => new Promise(() => {}) });
    app.openPlayerCard({ player: { id: 7 }, opener: 'body' });
    const ratings = (player) => {
      app.renderPlayerCardHeader(player);
      return world.$$('.player-card-ratings .modal-stat-value').map((v) => v.text);
    };
    assert.deepEqual(ratings(cardData()), ['6.3', '5.5']);
    assert.deepEqual(ratings(cardData({ form: 0, ep_next: null })), ['0.0', '-']);
  });

  test('a midfielder has attacking figures', (t) => {
    assert.deepEqual(details(t).rows, [
      ['Minutes | 81 | 810 total', 'Points | 5.5 | 55 total', 'Defcon | 6.0 | 60 total'],
      ['xG | 0.35 | 3.46 total', 'xA | 0.12 | 1.20 total', 'xGI | 0.47 | 4.66 total'],
      ['Starts | 9 / 18', 'Goals | 4', 'Assists | 3']
    ]);
  });

  test('a goalkeeper has saves, a defender clean sheets and defensive contributions', (t) => {
    assert.deepEqual(details(t, { position: 'GK' }).rows, [
      ['Minutes | 81 | 810 total', 'Points | 5.5 | 55 total', 'Saves | 3.0 | 30 total', 'xGC | 0.91 | 9.10 total'],
      ['Starts | 9 / 18', 'Clean sheets | 2']
    ]);
    assert.deepEqual(details(t, { position: 'DEF' }).rows[1], ['Starts | 9 / 18', 'Clean sheets | 2', 'Defcon 12+ | 5 / 10']);
    assert.equal(details(t, { position: 'FWD' }).rows[0].length, 2);
  });

  test('lists the fixtures by difficulty and the last matches', (t) => {
    const { host } = details(t);
    assert.deepEqual(host.querySelectorAll('.player-card-fixtures li').map((li) => [li.text, li.classList.names[0]]), [
      ['GW19 CHE (H)', 'fdr-hard'],
      ['GW20 HUL (A)', 'fdr-easy']
    ]);
    assert.deepEqual(host.querySelectorAll('.player-card-matches li').map((li) => li.text), [
      "GW18 LIV (A) 1-1 90' 1 pt",
      "GW17 BOU (H) 2-0 77' 9 pts",
      'GW16 EVE (A) 0-0 Did not play -'
    ]);
    assert.equal(host.querySelectorAll('h4').at(-1).text, 'Last 3 matches');
  });

  test('says so when there is nothing to list', (t) => {
    const { host } = details(t, { fixtures: [], recent: [], season: { ...SEASON, appearances: 0 } });
    assert.deepEqual(host.querySelectorAll('.player-card-none').map((p) => p.text), [
      'No fixtures scheduled', 'Has not played this season', 'No matches yet'
    ]);
  });
});
