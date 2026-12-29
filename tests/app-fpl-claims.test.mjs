import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { ANA, LINKED, STANDINGS, claim, freeAgent, squad, team, transactions } from './helpers/app-fixtures.mjs';
import { deferred, loadApp, plain, reply, settle, squash } from './helpers/app.mjs';

// Waiver claims and signings go to a real FPL account; a signing cannot be undone

const SQUAD = squad();
const [IN_A, IN_B, IN_C] = [freeAgent(201), freeAgent(202), freeAgent(203)];
const A = claim(IN_A, SQUAD[5]);
const B = claim(IN_B, SQUAD[6]);
const C = claim(IN_C, SQUAD[7]);
const pairs = (claims) => plain(claims).map((c) => [c.element_in, c.element_out]);

function waiversWorld(t, { tx = { claims: [A, B, C] }, link = {}, fetch = {} } = {}) {
  const world = loadApp(t, { storage: LINKED, fetch });
  const loaded = transactions(tx);
  const app = world.app({
    leagueId: '1',
    standingsData: STANDINGS,
    fplLinkConfig: { enabled: true },
    currentTab: 'live',
    currentLiveSubTab: 'waivers',
    fplLink: { entryId: ANA, tx: loaded, claims: loaded.claims, ...link }
  });
  return { world, app, card: world.$('#fplViewCard') };
}

describe('the claims list', () => {
  test('moving a claim up or down swaps it with its neighbour', (t) => {
    const { app } = waiversWorld(t);
    app.moveFplClaim(2, -1);
    assert.deepEqual(pairs(app.fplLink.claims), pairs([A, C, B]));
    app.moveFplClaim(0, 1);
    assert.deepEqual(pairs(app.fplLink.claims), pairs([C, A, B]));
  });

  test('removing a claim keeps the order of the others', (t) => {
    const { app } = waiversWorld(t);
    app.removeFplClaim(1);
    assert.deepEqual(pairs(app.fplLink.claims), pairs([A, C]));
  });

  test('edits never touch the list FPL has, so undo brings it back', (t) => {
    const { app } = waiversWorld(t);
    app.moveFplClaim(0, 1);
    app.removeFplClaim(0);
    assert.deepEqual(pairs(app.fplLink.tx.claims), pairs([A, B, C]));
    app.resetFplClaims();
    assert.deepEqual(pairs(app.fplLink.claims), pairs([A, B, C]));
    assert.equal(app.areFplClaimsDirty(), false);
  });

  test('is unsaved after a new order, a removal or another player out, and clean when back to the same', (t) => {
    const { app } = waiversWorld(t);
    const dirty = (claims) => {
      app.fplLink.claims = claims;
      return app.areFplClaimsDirty();
    };
    assert.equal(dirty([A, B, C]), false);
    assert.equal(dirty([{ ...A }, B, C]), false);
    assert.equal(dirty([B, A, C]), true);
    assert.equal(dirty([A, B]), true);
    assert.equal(dirty([A, B, C, C]), true);
    assert.equal(dirty([claim(IN_A, SQUAD[8]), B, C]), true);
    assert.equal(dirty([claim(IN_C, SQUAD[5]), B, C]), true);
    assert.equal(dirty(null), false);
  });
});

describe('making a claim', () => {
  const picking = () => ({ picker: { pos: 'ALL', sort: 'form', query: '', shown: 30 }, freeAgents: [IN_A, IN_B, IN_C] });

  test('in waivers adds it last and closes the picker without sending anything', (t) => {
    const { world, app } = waiversWorld(t, { tx: { claims: [A] }, link: picking() });
    app.pickFplPlayerIn(203);
    app.pickFplPlayerOut(8);
    assert.deepEqual(pairs(app.fplLink.claims), [[201, 6], [203, 8]]);
    assert.equal(app.fplLink.claims[1].player_in.web_name, 'Agent203');
    assert.equal(app.fplLink.claims[1].player_out.web_name, 'MID8');
    assert.equal(app.fplLink.picker, null);
    assert.equal(app.areFplClaimsDirty(), true);
    assert.deepEqual(world.requests, []);
  });

  test('in free agency asks for a confirmation instead', (t) => {
    const { world, app, card } = waiversWorld(t, { tx: { mode: 'free_agency' }, link: picking() });
    app.pickFplPlayerIn(203);
    app.pickFplPlayerOut(8);
    assert.equal(app.fplLink.picker.playerOut.element, 8);
    assert.deepEqual(pairs(app.fplLink.claims), []);
    assert.equal(card.querySelector('.fpl-confirm-text').text, 'Sign Agent203 for MID8 now?');
    assert.match(card.text, /cannot be undone/);
    assert.deepEqual(world.requests, []);
  });

  test('offers only players of the same position to go out, and not a pair already claimed', (t) => {
    const { app, card } = waiversWorld(t, { tx: { claims: [A] }, link: picking() });
    app.pickFplPlayerIn(201);
    const rows = card.querySelectorAll('[data-fpl-action="pick-out"]');
    assert.deepEqual(rows.map((r) => r.dataset.id), SQUAD.filter((p) => p.pos === 'MID').map((p) => String(p.element)));
    assert.deepEqual(rows.filter((r) => r.disabled).map((r) => r.dataset.id), ['6']);
    assert.match(rows[0].text, /Already claimed/);
  });

  test('going back undoes one step at a time and returns to the scroll position', (t) => {
    const { world, app } = waiversWorld(t, { tx: { mode: 'free_agency' }, link: picking() });
    world.window.scrollY = 640;
    app.pickFplPlayerIn(203);
    app.pickFplPlayerOut(8);
    app.backFplPicker();
    assert.equal(app.fplLink.picker.playerOut, null);
    assert.equal(app.fplLink.picker.playerIn.element, 203);
    app.backFplPicker();
    assert.equal(app.fplLink.picker.playerIn, null);
    assert.deepEqual(world.window.scrolls, [[0, 640]]);
  });
});

describe('saving claims', () => {
  test('sends only the element ids, in priority order', async (t) => {
    const { world, app } = waiversWorld(t, {
      fetch: { '/api/fpl/waivers/save': { claims: [B, A] }, '/api/fpl/transactions': transactions({ claims: [B, A] }) }
    });
    app.moveFplClaim(1, -1);
    app.removeFplClaim(2);
    await app.saveFplClaims();
    assert.deepEqual(world.requests[0], {
      url: '/api/fpl/waivers/save',
      method: 'POST',
      body: { key: 'key-ana', claims: [{ element_in: 202, element_out: 7 }, { element_in: 201, element_out: 6 }] }
    });
    await settle();
  });

  test('takes over what FPL kept and says so', async (t) => {
    const { app, card } = waiversWorld(t, {
      fetch: { '/api/fpl/waivers/save': { claims: [A] }, '/api/fpl/transactions': transactions({ claims: [A] }) }
    });
    app.moveFplClaim(0, 1);
    await app.saveFplClaims();
    await settle();
    assert.deepEqual(pairs(app.fplLink.claims), pairs([A]));
    assert.equal(app.areFplClaimsDirty(), false);
    assert.equal(card.querySelector('.fpl-link-success').text, 'Saved on FPL');
  });

  test('a refused save keeps the edits, shows the reason and does not reload over them', async (t) => {
    const { world, app, card } = waiversWorld(t, {
      fetch: { '/api/fpl/waivers/save': reply(502, { error: 'FPL did not take it' }) }
    });
    app.removeFplClaim(0);
    await app.saveFplClaims();
    await settle();
    assert.deepEqual(pairs(app.fplLink.claims), pairs([B, C]));
    assert.equal(card.querySelector('.fpl-link-error').text, 'FPL did not take it');
    assert.equal(world.requests.length, 1);
  });

  test('when waivers have just closed the edits are dropped and the new state is loaded', async (t) => {
    const { app, card } = waiversWorld(t, {
      fetch: {
        '/api/fpl/waivers/save': reply(409, { error: 'Waivers are closed', code: 'wrong_mode' }),
        '/api/fpl/transactions': transactions({ mode: 'free_agency', claims: [A] })
      }
    });
    app.removeFplClaim(0);
    await app.saveFplClaims();
    await settle();
    assert.deepEqual(pairs(app.fplLink.claims), pairs([A]));
    assert.equal(card.querySelector('h3').text, 'Free agency · GW19');
    assert.equal(card.querySelector('.fpl-link-error').text, 'Waivers are closed');
  });

  test('a second tap while saving sends nothing', async (t) => {
    const answer = deferred();
    const { world, app } = waiversWorld(t, { fetch: { '/api/fpl/waivers/save': () => answer.promise } });
    app.saveFplClaims();
    await app.saveFplClaims();
    await settle();
    assert.equal(world.requests.length, 1);
    answer.resolve(reply(500, {}));
    await settle();
  });

  test('an answer for an account that was switched away from is dropped', async (t) => {
    const answer = deferred();
    const { app } = waiversWorld(t, { fetch: { '/api/fpl/waivers/save': () => answer.promise } });
    const saving = app.saveFplClaims();
    app.fplLink = { entryId: 102 };
    answer.resolve({ claims: [A] });
    await saving;
    assert.deepEqual(plain(app.fplLink), { entryId: 102 });
  });
});

describe('loading transactions', () => {
  test('fills the list for the connected account', async (t) => {
    const { world, app } = waiversWorld(t, {
      link: { tx: undefined, claims: undefined },
      fetch: { '/api/fpl/transactions': transactions({ claims: [C] }) }
    });
    await app.loadFplTransactions();
    assert.deepEqual(world.requests[0].body, { key: 'key-ana' });
    assert.deepEqual(pairs(app.fplLink.claims), pairs([C]));
  });

  test('keeps unsaved edits', async (t) => {
    const { app } = waiversWorld(t, { fetch: { '/api/fpl/transactions': transactions({ claims: [C] }) } });
    app.removeFplClaim(0);
    await app.loadFplTransactions();
    assert.deepEqual(pairs(app.fplLink.claims), pairs([B, C]));
    assert.deepEqual(pairs(app.fplLink.tx.claims), pairs([A, B, C]));
  });

  test('a failure is shown with a way to try again', async (t) => {
    const { app, card } = waiversWorld(t, { fetch: { '/api/fpl/transactions': reply(500, { error: 'Not now' }) } });
    await app.loadFplTransactions();
    assert.equal(card.querySelector('.fpl-link-error').text, 'Not now');
    assert.ok(card.querySelector('[data-fpl-action="reload-waivers"]'));
  });
});

describe('signing a free agent', () => {
  const ready = (t, answer) => {
    const newSquad = squad().map((p) => (p.element === 8 ? { ...IN_C, element: 203 } : p));
    const { world, app, card } = waiversWorld(t, {
      tx: { mode: 'free_agency' },
      link: {
        picker: { pos: 'ALL', sort: 'form', query: '', shown: 30, playerIn: IN_C, playerOut: SQUAD[7] },
        freeAgents: [IN_A, IN_C],
        team: team(),
        lineup: SQUAD.map((p) => p.element)
      },
      fetch: {
        '/api/fpl/free-agent': answer ?? { squad: newSquad },
        '/api/fpl/transactions': transactions({ mode: 'free_agency', squad: newSquad }),
        '/api/fpl/free-agents/1': { players: [IN_A] },
        '/api/fpl/team': team('4-4-2', { event: 20 })
      }
    });
    Object.assign(app, { playerDataCache: { all: {} }, transfersData: {}, transfersDataLoaded: true });
    return { world, app, card };
  };

  test('sends the two players once, however often the button is tapped', async (t) => {
    const { world, app } = ready(t);
    app.signFplFreeAgent();
    app.signFplFreeAgent();
    await settle();
    const signings = world.requests.filter((r) => r.url === '/api/fpl/free-agent');
    assert.deepEqual(signings, [
      { url: '/api/fpl/free-agent', method: 'POST', body: { key: 'key-ana', element_in: 203, element_out: 8 } }
    ]);
  });

  test('confirms it and refreshes everything that shows who owns whom', async (t) => {
    const { world, app, card } = ready(t);
    await app.signFplFreeAgent();
    await settle();
    assert.equal(card.querySelector('.fpl-link-success').text, 'Signed Agent203 for MID8');
    assert.equal(app.fplLink.picker, null);
    assert.equal(app.fplLink.freeAgents, null);
    assert.equal(app.fplLink.team.event, 20);
    assert.deepEqual([plain(app.playerDataCache), app.transfersData, app.transfersDataLoaded], [{}, null, false]);
    const reloaded = world.requests.slice(1).map((r) => r.url);
    assert.deepEqual(reloaded.sort(), ['/api/fpl/team', '/api/fpl/transactions']);
  });

  test('a failure stays on the confirm step with the reason and changes nothing', async (t) => {
    const { world, app, card } = ready(t, reply(502, { error: 'FPL did not answer' }));
    await app.signFplFreeAgent();
    await settle();
    assert.equal(card.querySelector('.fpl-link-error').text, 'FPL did not answer');
    assert.equal(app.fplLink.picker.playerIn.element, 203);
    assert.equal(app.transfersDataLoaded, true);
    assert.equal(world.requests.length, 1);
  });

  test('when somebody else was faster the picker starts again with a fresh list', async (t) => {
    const { app, card } = ready(t, reply(409, { error: 'He is taken', code: 'not_available' }));
    await app.signFplFreeAgent();
    await settle();
    assert.equal(app.fplLink.picker.playerIn, null);
    assert.equal(card.querySelector('.fpl-link-error').text, 'He is taken');
    assert.deepEqual(plain(app.fplLink.freeAgents).map((p) => p.element), [201]);
  });

  test('when free agency has closed the picker closes too', async (t) => {
    const { world, app, card } = ready(t, reply(409, { error: 'Too late', code: 'wrong_mode' }));
    await app.signFplFreeAgent();
    await settle();
    assert.equal(app.fplLink.picker, null);
    assert.equal(card.querySelector('.fpl-link-error').text, 'Too late');
    assert.deepEqual(world.requests.map((r) => r.url), ['/api/fpl/free-agent', '/api/fpl/transactions']);
  });
});

describe('the free agent picker', () => {
  const PLAYERS = [
    freeAgent(1, { web_name: 'Ødegaard', full_name: 'Martin Ødegaard', form: 5, total_points: 10, ep_next: 1 }),
    freeAgent(2, { web_name: 'Gvardiol', full_name: 'Joško Gvardiol', pos: 'DEF', form: 7, total_points: 5, ep_next: 2 }),
    freeAgent(3, { web_name: 'Isak', full_name: 'Alexander Isak', pos: 'FWD', form: 1, total_points: 90, ep_next: 9, status: 'i', chance: 0 })
  ];
  const open = (t, options = {}) => {
    const { world, app, card } = waiversWorld(t, { link: { freeAgents: PLAYERS }, ...options });
    app.setupFplLink();
    app.openFplPicker();
    const names = () => world.$$('#fplPickerResults .fpl-player-name').map((n) => n.text);
    return { world, app, card, names };
  };

  test('lists everybody by form at first and by the chosen figure after', (t) => {
    const { world, names } = open(t);
    assert.deepEqual(names(), ['Gvardiol', 'Ødegaard', 'Isak']);
    for (const [sort, expected] of [
      ['total_points', ['Isak', 'Ødegaard', 'Gvardiol']],
      ['ep_next', ['Isak', 'Gvardiol', 'Ødegaard']]
    ]) {
      const select = world.$('#fplPickerSort');
      select.value = sort;
      select.fire('change');
      assert.deepEqual(names(), expected, sort);
    }
  });

  test('filters by position', (t) => {
    const { world, names } = open(t);
    world.$('[data-pos="DEF"]').click();
    assert.deepEqual(names(), ['Gvardiol']);
    assert.equal(world.$('[data-pos="DEF"]').getAttribute('aria-pressed'), 'true');
  });

  test('finds accented names typed without accents, in the short or the full name', (t) => {
    const { world, names } = open(t);
    const type = (text) => {
      const input = world.$('#fplPickerSearch');
      input.value = text;
      input.fire('input');
      return names();
    };
    assert.deepEqual(type('odegaard'), ['Ødegaard']);
    assert.deepEqual(type('  JOSKO '), ['Gvardiol']);
    assert.deepEqual(type('nobody'), []);
    assert.equal(world.$('#fplPickerResults').text, 'No players found');
  });

  test('typing survives another render of the screen', (t) => {
    const { world, app, names } = open(t);
    const input = world.$('#fplPickerSearch');
    input.value = 'isak';
    input.fire('input');
    app.renderFplLink();
    assert.equal(world.$('#fplPickerSearch').value, 'isak');
    assert.deepEqual(names(), ['Isak']);
  });

  test('shows the three figures and a warning for a player who is not fit', (t) => {
    const { world } = open(t);
    const row = world.$('#fplPickerResults [data-id="3"]');
    assert.deepEqual(row.querySelectorAll('.fpl-stat').map((s) => s.text), ['1.0', '90', '9.0']);
    assert.match(row.querySelector('.fpl-news').text, /Injured 0%/);
    assert.equal(world.$('#fplPickerResults [data-id="2"] .fpl-news'), null);
  });

  test('shows thirty at a time', (t) => {
    const many = Array.from({ length: 65 }, (_, i) => freeAgent(i + 1));
    const { world, names } = open(t, { link: { freeAgents: many } });
    assert.equal(names().length, 30);
    world.$('[data-fpl-action="picker-more"]').click();
    assert.equal(names().length, 60);
    world.$('[data-fpl-action="picker-more"]').click();
    assert.equal(names().length, 65);
    assert.equal(world.$('[data-fpl-action="picker-more"]'), null);
  });

  test('loads the free agents of the league once, and again after a failure', async (t) => {
    let fail = true;
    const { world, app, names } = open(t, {
      link: { freeAgents: null },
      fetch: { '/api/fpl/free-agents/1': () => (fail ? reply(500, { error: 'No list' }) : { players: PLAYERS }) }
    });
    await settle();
    assert.equal(world.$('#fplPickerResults .fpl-link-error').text, 'No list');
    fail = false;
    world.$('[data-fpl-action="picker-reload"]').click();
    await settle();
    assert.equal(names().length, 3);
    app.closeFplPicker();
    app.openFplPicker();
    assert.equal(world.requests.length, 2);
    assert.equal(world.requests[1].method, 'GET');
  });
});

describe('the waivers screen', () => {
  const show = (t, options) => {
    const { world, app, card } = waiversWorld(t, options);
    app.setupFplLink();
    app.renderFplLink();
    return { world, app, card };
  };

  test('shows when waivers run, the order with my place in it, and my claims by priority', (t) => {
    const { card } = show(t);
    assert.equal(card.querySelector('h3').text, 'Waivers · GW19');
    assert.equal(squash(card.querySelector('.fpl-view-header p').text), 'Processed Tue, Dec 29, 05:30 PM');
    assert.deepEqual(card.querySelectorAll('.fpl-order li').map((li) => li.text), ['1. Bravo', '2. Alpha']);
    assert.equal(card.querySelector('.fpl-order .is-me').text, '2. Alpha');
    const names = card.querySelectorAll('.fpl-claims li').map((li) => li.querySelectorAll('.fpl-player-name').map((n) => n.text));
    assert.deepEqual(names, [['Agent201', 'MID6'], ['Agent202', 'MID7'], ['Agent203', 'MID8']]);
  });

  test('the first claim cannot go up and the last cannot go down', (t) => {
    const { card } = show(t);
    const disabled = (action) => card.querySelectorAll(`[data-fpl-action="${action}"]`).map((b) => b.disabled);
    assert.deepEqual(disabled('claim-up'), [true, false, false]);
    assert.deepEqual(disabled('claim-down'), [false, false, true]);
    assert.deepEqual(disabled('claim-remove'), [false, false, false]);
  });

  test('the buttons act on the claim they stand next to', (t) => {
    const { app, card } = show(t);
    card.querySelectorAll('[data-fpl-action="claim-down"]')[0].click();
    assert.deepEqual(pairs(app.fplLink.claims), pairs([B, A, C]));
    card.querySelectorAll('[data-fpl-action="claim-remove"]')[2].click();
    assert.deepEqual(pairs(app.fplLink.claims), pairs([B, A]));
    card.querySelector('[data-fpl-action="reset-waivers"]').click();
    assert.deepEqual(pairs(app.fplLink.claims), pairs([A, B, C]));
  });

  test('in free agency claims are read only and signing is offered', (t) => {
    const { card } = show(t, { tx: { mode: 'free_agency', claims: [A], processed: [{ ...B, accepted: true }, { ...C, accepted: false }] } });
    assert.equal(card.querySelector('[data-fpl-action="picker-open"]').text, 'Sign a free agent');
    assert.equal(card.querySelector('[data-fpl-action="claim-up"]'), null);
    assert.deepEqual(card.querySelectorAll('.fpl-claim-result').map((r) => r.text), ['Accepted', 'Not accepted']);
  });

  test('says when transfers are closed, still loading, or there are no claims', (t) => {
    assert.match(show(t, { tx: { mode: 'closed' } }).card.text, /Transfers are closed right now/);
    assert.equal(show(t, { link: { tx: null, claims: null } }).card.text, 'Loading transactions...');
    assert.match(show(t, { tx: { claims: [] } }).card.text, /No claims yet\./);
  });
});
