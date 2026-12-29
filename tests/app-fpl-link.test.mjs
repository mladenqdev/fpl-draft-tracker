import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { describe, test } from 'node:test';
import { ANA, BORIS, CECA, LINK_CONFIG, STANDINGS, team, transactions } from './helpers/app-fixtures.mjs';
import { deferred, loadApp, plain, reply, settle } from './helpers/app.mjs';

const CODE_URL = 'https://draft.premierleague.com/#code=abc123';

function linkWorld(t, { fields = {}, ...options } = {}) {
  const world = loadApp(t, options);
  const app = world.app({
    leagueId: '1',
    standingsData: STANDINGS,
    fplLinkConfig: LINK_CONFIG,
    currentTab: 'live',
    currentLiveSubTab: 'pick',
    fplLink: { entryId: ANA },
    ...fields
  });
  return { world, app };
}

describe('which account Pick team and Waivers act for', () => {
  const entryFor = (t, storage, liveEntryId = null) => linkWorld(t, { storage, fields: { liveEntryId } }).app.getFplEntryId();

  test('the connected one, whatever team the Live view shows', (t) => {
    assert.equal(entryFor(t, { [`fpl_link_${BORIS}`]: 'k' }, CECA), BORIS);
  });

  test('the connected one, whatever the default team is', (t) => {
    assert.equal(entryFor(t, { [`fpl_link_${BORIS}`]: 'k', fpl_default_team: ANA }, CECA), BORIS);
  });

  test('with two connected, the default team first, then the one on screen, then the first', (t) => {
    const two = { [`fpl_link_${BORIS}`]: 'k', [`fpl_link_${CECA}`]: 'k' };
    assert.equal(entryFor(t, { ...two, fpl_default_team: CECA }, BORIS), CECA);
    assert.equal(entryFor(t, two, CECA), CECA);
    assert.equal(entryFor(t, two, ANA), BORIS);
  });

  test('with none connected it is only a hint: default, on screen, first in the table', (t) => {
    assert.equal(entryFor(t, { fpl_default_team: CECA }, BORIS), CECA);
    assert.equal(entryFor(t, {}, BORIS), BORIS);
    assert.equal(entryFor(t, {}), ANA);
  });

  test('never a team from another league', (t) => {
    assert.equal(entryFor(t, { fpl_link_999: 'k', fpl_default_team: 999 }, 999), ANA);
  });
});

describe('when the feature is offered', () => {
  test('only when the server has it, in the home league, with standings loaded', (t) => {
    const { app } = linkWorld(t);
    const available = (fields) => Object.assign(app, { fplLinkConfig: LINK_CONFIG, isHomeLeague: true, standingsData: STANDINGS }, fields).isFplLinkAvailable();
    assert.equal(available({}), true);
    assert.equal(available({ fplLinkConfig: null }), false);
    assert.equal(available({ fplLinkConfig: { enabled: false } }), false);
    assert.equal(available({ isHomeLeague: false }), false);
    assert.equal(available({ standingsData: null }), false);
    assert.equal(available({ standingsData: [] }), false);
  });

  test('the segment on screen falls back to Live when its feature is not available', (t) => {
    const { app } = linkWorld(t);
    const view = (currentLiveSubTab, entryId, isHomeLeague = true) =>
      Object.assign(app, { currentLiveSubTab, isHomeLeague, fplLink: { entryId } }).getLiveView();
    assert.deepEqual(['live', 'pick', 'waivers', 'scout'].map((tab) => view(tab, ANA)), ['live', 'pick', 'waivers', 'scout']);
    assert.deepEqual(['live', 'pick', 'waivers', 'scout'].map((tab) => view(tab, null)), ['live', 'live', 'live', 'scout']);
    assert.equal(view('scout', ANA, false), 'live');
  });

  test('the Live segments follow: hidden for a guest league, shortened without the feature', (t) => {
    const { world, app } = linkWorld(t);
    const shown = () => world.$$('#liveSubTabs .sub-tab').filter((tab) => !tab.classList.contains('hidden')).map((tab) => tab.dataset.subtab);
    app.syncFplLink();
    assert.deepEqual(shown(), ['live', 'pick', 'waivers', 'scout']);
    assert.equal(world.$('#liveSubTabs').classList.contains('hidden'), false);
    app.fplLinkConfig = null;
    app.syncFplLink();
    assert.deepEqual(shown(), ['live', 'scout']);
    app.isHomeLeague = false;
    app.syncFplLink();
    assert.equal(world.$('#liveSubTabs').classList.contains('hidden'), true);
    assert.equal(world.$('#liveCard').classList.contains('hidden'), false);
  });
});

describe('switching team or segment', () => {
  test('unsaved edits survive as long as the account stays the same', (t) => {
    const { app } = linkWorld(t, { storage: { [`fpl_link_${ANA}`]: 'k' } });
    const saved = team();
    const edited = saved.picks.map((p) => p.element);
    [edited[1], edited[12]] = [edited[12], edited[1]];
    app.fplLink = { entryId: ANA, team: saved, lineup: edited };
    app.liveEntryId = CECA;
    app.syncFplLink();
    assert.deepEqual(plain(app.fplLink.lineup), edited);
  });

  test('another account starts from nothing', (t) => {
    const { app } = linkWorld(t, { fields: { liveEntryId: CECA, fplLink: { entryId: ANA, open: true, input: 'x' } } });
    app.syncFplLink();
    assert.deepEqual(plain(app.fplLink), { entryId: CECA });
  });

  test('opening a segment loads what it shows, but never over unsaved edits or a running load', async (t) => {
    const { world, app } = linkWorld(t, {
      storage: { [`fpl_link_${ANA}`]: 'k' },
      fetch: { '/api/fpl/team': team(), '/api/fpl/transactions': transactions() }
    });
    app.switchLiveSubTab('pick');
    app.loadFplView();
    await settle();
    app.switchLiveSubTab('waivers');
    await settle();
    assert.deepEqual(world.requests.map((r) => r.url), ['/api/fpl/team', '/api/fpl/transactions']);
    assert.deepEqual(world.urls, [['push', '#live/pick'], ['push', '#live/waivers']]);

    app.fplLink.lineup = [...app.fplLink.lineup].reverse();
    app.switchLiveSubTab('pick');
    app.fplLink.saving = true;
    app.switchLiveSubTab('waivers');
    await settle();
    assert.equal(world.requests.length, 2);
  });

  test('the Scout segment loads the Scout team, without an FPL account', (t) => {
    const { world, app } = linkWorld(t, { fields: { fplLinkConfig: null, fplLink: { entryId: null } } });
    const calls = world.spy(app, 'loadScoutTeam');
    app.switchLiveSubTab('scout');
    assert.equal(calls.length, 1);
    assert.equal(world.$('#scoutTeamSection').classList.contains('hidden'), false);
    assert.equal(world.$('#liveCard').classList.contains('hidden'), true);
  });

  test('the message about the last save is gone after leaving its segment', (t) => {
    const { app } = linkWorld(t, { fields: { fplLink: { entryId: ANA, message: { view: 'pick', text: 'Saved on FPL' } } } });
    app.switchLiveSubTab('live');
    assert.equal(app.fplLink.message, null);
  });
});

describe('requests to our FPL routes', () => {
  test('never overlap: the server may renew the login on any of them', async (t) => {
    const answers = [deferred(), deferred(), deferred()];
    let n = 0;
    const { world, app } = linkWorld(t, { fetch: () => answers[n++].promise });
    const results = [app.fplRequest('a', {}), app.fplRequest('b', {}), app.fplRequest('c', {})];
    await settle();
    assert.deepEqual(world.requests.map((r) => r.url), ['/api/fpl/a']);
    // A failed one does not block the queue
    answers[0].resolve(reply(500, { error: 'no' }));
    await assert.rejects(results[0], { message: 'no' });
    await settle();
    assert.deepEqual(world.requests.map((r) => r.url), ['/api/fpl/a', '/api/fpl/b']);
    answers[1].resolve({ ok: 1 });
    answers[2].resolve({ ok: 2 });
    assert.deepEqual(plain(await Promise.all(results.slice(1))), [{ ok: 1 }, { ok: 2 }]);
  });

  test('are a GET without a body and a JSON POST with one', async (t) => {
    const { world, app } = linkWorld(t, { fetch: () => ({}) });
    await app.fplRequest('free-agents/1');
    await app.fplRequest('team', { key: 'k' });
    assert.deepEqual(world.requests, [
      { url: '/api/fpl/free-agents/1', method: 'GET', body: undefined },
      { url: '/api/fpl/team', method: 'POST', body: { key: 'k' } }
    ]);
  });

  test('turn every kind of failure into a message a person can read', async (t) => {
    const answers = {
      '/api/fpl/refused': reply(409, { error: 'Your squad changed', code: 'stale_team' }),
      '/api/fpl/page': reply(502, '<html>'),
      '/api/fpl/empty': reply(200, 'not json'),
      '/api/fpl/offline': () => Promise.reject(new TypeError('Failed to fetch'))
    };
    const { app } = linkWorld(t, { fetch: answers });
    await assert.rejects(app.fplRequest('refused', {}), { message: 'Your squad changed', code: 'stale_team' });
    await assert.rejects(app.fplRequest('page', {}), { message: 'Something went wrong. Try again.' });
    await assert.rejects(app.fplRequest('empty', {}), { message: 'Something went wrong. Try again.' });
    await assert.rejects(app.fplRequest('offline', {}), { message: 'Could not reach the server. Try again.' });
  });
});

describe('a login the server no longer accepts', () => {
  const invalid = reply(401, { error: 'Connect again', code: 'link_invalid' });
  const storage = { [`fpl_link_${ANA}`]: 'old-key' };

  test('is tried once more after a moment, and that can be enough', async (t) => {
    const answers = [invalid, { fine: true }];
    const { world, app } = linkWorld(t, { storage, fetch: () => answers.shift() });
    const result = app.fplTeamRequest('team');
    await settle();
    assert.equal(world.requests.length, 1);
    world.clock.tick(1500);
    assert.deepEqual(plain(await result), { fine: true });
    assert.equal(world.localStorage.getItem(`fpl_link_${ANA}`), 'old-key');
  });

  test('after the second refusal is forgotten, with the reason on screen', async (t) => {
    const { world, app } = linkWorld(t, { storage, fetch: () => invalid });
    const result = assert.rejects(app.fplTeamRequest('team'), { message: 'Connect again' });
    await settle();
    world.clock.tick(1500);
    await result;
    assert.equal(world.requests.length, 2);
    assert.equal(world.localStorage.getItem(`fpl_link_${ANA}`), null);
    assert.deepEqual(plain(app.fplLink), { entryId: ANA, notice: 'Connect again' });
    assert.equal(world.$('#fplLinkCard .fpl-link-notice').text, 'Connect again');
  });

  test('keeps a new key that a reconnect stored in the meantime', async (t) => {
    const { world, app } = linkWorld(t, { storage, fetch: () => invalid });
    const result = assert.rejects(app.fplTeamRequest('team'));
    await settle();
    world.localStorage.setItem(`fpl_link_${ANA}`, 'new-key');
    world.clock.tick(1500);
    await result;
    assert.equal(world.localStorage.getItem(`fpl_link_${ANA}`), 'new-key');
    // Both tries are for the login the request started with
    assert.deepEqual(world.requests.map((r) => r.body.key), ['old-key', 'old-key']);
  });

  test('any other failure is reported at once and keeps the login', async (t) => {
    const { world, app } = linkWorld(t, { storage, fetch: () => reply(502, { error: 'FPL is down', code: 'upstream' }) });
    await assert.rejects(app.fplTeamRequest('team'), { message: 'FPL is down' });
    assert.equal(world.requests.length, 1);
    assert.deepEqual(world.clock.pending(), []);
    assert.equal(world.localStorage.getItem(`fpl_link_${ANA}`), 'old-key');
  });
});

describe('the login address', () => {
  test('is a PKCE S256 request for a code', async (t) => {
    const { world, app } = linkWorld(t);
    const url = new URL(await app.buildFplAuthorizeUrl());
    const verifier = world.localStorage.getItem('fpl_pkce');
    assert.equal(url.origin + url.pathname, 'https://login.example/authorize');
    assert.deepEqual(Object.fromEntries(url.searchParams), {
      client_id: 'client-1',
      redirect_uri: 'https://draft.premierleague.com/',
      response_type: 'code',
      scope: 'openid profile offline_access',
      code_challenge: createHash('sha256').update(verifier).digest('base64url'),
      code_challenge_method: 'S256',
      response_mode: 'fragment'
    });
    // The login page wants %20 between scopes, not +
    assert.match(url.search, /scope=openid%20profile%20offline_access/);
    assert.ok(!url.href.includes(verifier));
  });

  test('uses a verifier of the length and alphabet PKCE allows', (t) => {
    const { app } = linkWorld(t);
    assert.match(app.getFplVerifier(), /^[A-Za-z0-9_-]{64}$/);
  });

  test('keeps the verifier until a connect succeeds, so a code on its way still works', async (t) => {
    const { world, app } = linkWorld(t);
    const first = await app.buildFplAuthorizeUrl();
    assert.equal(await app.buildFplAuthorizeUrl(), first);
    world.localStorage.removeItem('fpl_pkce');
    assert.notEqual(await app.buildFplAuthorizeUrl(), first);
  });

  test('base64url has no characters an address would change', (t) => {
    const app = loadApp(t).app();
    assert.equal(app.toBase64Url([251, 255, 254]), '-__-');
    assert.equal(app.toBase64Url([1]), 'AQ');
  });

  test('without HTTPS the panel says why it cannot be made', async (t) => {
    const { world, app } = linkWorld(t, { globals: { crypto: { getRandomValues: (a) => a } } });
    await app.openFplConnect();
    assert.match(world.$('#fplLinkCard .fpl-link-error').text, /needs HTTPS/);
    assert.equal(world.$('#fplLinkAuthorize').getAttribute('aria-disabled'), 'true');
  });
});

describe('pasting the code', () => {
  const pasteWorld = (t, readText, options = {}) => {
    const made = linkWorld(t, { navigator: { clipboard: { readText } }, ...options });
    made.app.fplLink.open = true;
    made.app.renderFplLink();
    made.submitted = made.world.spy(made.app, 'submitFplCode');
    return made;
  };

  test('an FPL address or a bare code is sent at once', async (t) => {
    for (const text of [` ${CODE_URL}\n`, 'code=abc123&state=1', 'https://draft.premierleague.com/?error=x']) {
      const { app, submitted } = pasteWorld(t, async () => text);
      await app.pasteFplCode();
      assert.deepEqual(submitted, [['submitFplCode', text.trim()]]);
      assert.equal(app.fplLink.input, text.trim());
    }
  });

  test('anything else is neither sent nor shown: it may be a password', async (t) => {
    for (const text of ['hunter2', 'https://example.com/', 'my secret note']) {
      const { world, app, submitted } = pasteWorld(t, async () => text);
      await app.pasteFplCode();
      assert.deepEqual(submitted, []);
      assert.equal(app.fplLink.input, undefined);
      assert.ok(!world.$('#fplLinkCard').innerHTML.includes(text));
      assert.match(app.fplLink.error, /not the FPL address/);
    }
  });

  test('an empty or blocked clipboard puts the cursor in the field', async (t) => {
    for (const readText of [async () => '  ', async () => Promise.reject(new Error('denied'))]) {
      const { world, app, submitted } = pasteWorld(t, readText);
      await app.pasteFplCode();
      assert.deepEqual(submitted, []);
      assert.equal(world.document.activeElement.id, 'fplLinkInput');
    }
  });

  test('is ignored when the account changed while the clipboard was read', async (t) => {
    const text = deferred();
    const { app, submitted } = pasteWorld(t, () => text.promise);
    const pasting = app.pasteFplCode();
    app.fplLink = { entryId: BORIS };
    text.resolve(CODE_URL);
    await pasting;
    assert.deepEqual(submitted, []);
  });
});

describe('connecting', () => {
  test('sends the address, the verifier and the team, and remembers the key for the team FPL names', async (t) => {
    const { world, app } = linkWorld(t, {
      storage: { fpl_pkce: 'verifier-1' },
      fetch: { '/api/fpl/connect': { entry_id: BORIS, key: 'key-boris' }, '/api/fpl/team': team() }
    });
    app.fplLink.open = true;
    await app.submitFplCode(` ${CODE_URL} `);
    await settle();
    assert.deepEqual(world.requests[0].body, { url: CODE_URL, verifier: 'verifier-1', league_id: '1', entry_id: ANA });
    assert.deepEqual(world.localStorage.all(), { [`fpl_link_${BORIS}`]: 'key-boris' });
    // The view follows the account that was really connected
    assert.equal(app.fplLink.entryId, BORIS);
    assert.deepEqual(world.requests[1], { url: '/api/fpl/team', method: 'POST', body: { key: 'key-boris' } });
    assert.match(world.$('#fplLinkCard').text, /Connected Bravo/);
  });

  test('refuses to spend the same code twice', async (t) => {
    const { world, app } = linkWorld(t, { fetch: () => reply(400, { error: 'Code expired', code: 'bad_code' }) });
    app.fplLink.open = true;
    await app.submitFplCode(CODE_URL);
    assert.equal(world.$('#fplLinkCard .fpl-link-error').text, 'Code expired');
    await app.submitFplCode(CODE_URL);
    assert.equal(world.requests.length, 1);
    assert.match(app.fplLink.error, /already tried/);
  });

  test('allows the same code again when the failure was not about the code', async (t) => {
    const { world, app } = linkWorld(t, { fetch: () => reply(502, { error: 'FPL is down', code: 'upstream' }) });
    await app.submitFplCode(CODE_URL);
    await app.submitFplCode(CODE_URL);
    assert.equal(world.requests.length, 2);
  });

  test('sends nothing while a connect is running or without an address', async (t) => {
    const { world, app } = linkWorld(t);
    await app.submitFplCode('  ');
    app.fplLink.busy = true;
    await app.submitFplCode(CODE_URL);
    assert.deepEqual(world.requests, []);
  });

  test('works from the panel: open, type, submit', async (t) => {
    const { world, app } = linkWorld(t, { fetch: { '/api/fpl/connect': { entry_id: ANA, key: 'k' }, '/api/fpl/team': team() } });
    app.setupFplLink();
    app.renderFplLink();
    world.$('[data-fpl-action="open"]').click();
    await settle();
    assert.match(world.$('#fplLinkAuthorize').href, /^https:\/\/login\.example\/authorize\?/);
    const input = world.$('#fplLinkInput');
    input.value = CODE_URL;
    input.fire('input');
    // A render in between must not lose the text
    app.renderFplLink();
    assert.equal(world.$('#fplLinkInput').value, CODE_URL);
    assert.equal(world.$('.fpl-link-form').fire('submit').defaultPrevented, true);
    await settle();
    assert.equal(world.requests[0].body.url, CODE_URL);
    assert.equal(world.$('.fpl-link-status').text, 'Connected');
  });
});

describe('disconnecting', () => {
  const storage = { [`fpl_link_${ANA}`]: 'key-ana', [`fpl_link_${BORIS}`]: 'key-boris' };

  test('asks first, then forgets the key here and tells the server', async (t) => {
    const { world, app } = linkWorld(t, { storage, fetch: { '/api/fpl/disconnect': {} } });
    app.setupFplLink();
    app.renderFplLink();
    world.$('[data-fpl-action="ask-disconnect"]').click();
    assert.match(world.$('.fpl-link-confirm').text, /Disconnect this team\?/);
    assert.deepEqual(world.requests, []);
    world.$('[data-fpl-action="disconnect"]').click();
    await settle();
    assert.deepEqual(world.localStorage.all(), { [`fpl_link_${BORIS}`]: 'key-boris' });
    assert.deepEqual(world.requests.map((r) => [r.url, r.body]), [['/api/fpl/disconnect', { key: 'key-ana' }]]);
  });

  test('works on the device even when the server cannot be reached, and says what may remain', async (t) => {
    const { world, app } = linkWorld(t, { storage, fetch: () => Promise.reject(new Error('offline')) });
    await app.disconnectFpl();
    assert.equal(world.localStorage.getItem(`fpl_link_${ANA}`), null);
    assert.match(world.$('#errorMessage').text, /server copy may remain/);
  });
});

describe('the connect panel', () => {
  const panel = (t, navigator, link = {}) => {
    const { app, world } = linkWorld(t, { navigator });
    app.fplLink = { entryId: ANA, open: true, ...link };
    app.renderFplLink();
    return world.$('#fplLinkCard');
  };

  test('explains how to copy the address on each kind of phone', (t) => {
    assert.match(panel(t, { userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0)' }).text, /tap Share, then Copy/);
    assert.match(panel(t, { userAgent: 'Mozilla/5.0 (Linux; Android 15)' }).text, /open it in your browser from the menu/);
    assert.doesNotMatch(panel(t, { userAgent: 'Mozilla/5.0 (Macintosh)' }).text, /inside the app/);
  });

  test('offers the paste button only where the clipboard can be read', (t) => {
    assert.equal(panel(t, {}).querySelector('[data-fpl-action="paste"]'), null);
    assert.ok(panel(t, { clipboard: { readText: async () => '' } }).querySelector('[data-fpl-action="paste"]'));
  });

  test('is locked while connecting', (t) => {
    const card = panel(t, {}, { busy: true, authorizeUrl: 'https://login.example/' });
    assert.equal(card.querySelector('#fplLinkSubmit').text, 'Connecting...');
    assert.ok(card.querySelectorAll('button').every((b) => b.disabled));
    assert.equal(card.querySelector('#fplLinkAuthorize').href, undefined);
  });

  test('the account line says how long the login is good for', (t) => {
    const app = loadApp(t).app();
    assert.equal(app.formatFplLinkStatus({ expires_in_s: 1859, refresh_count: 3 }), 'Token valid for 30 min · refreshed 3×');
    assert.equal(app.formatFplLinkStatus({ expires_in_s: 30, refresh_count: 0 }), 'Token about to expire');
    assert.equal(app.formatFplLinkStatus(null), '');
    assert.equal(app.formatFplLinkStatus({}), '');
  });
});

test('focus stays on the same control when the screen is drawn again', (t) => {
  const { world, app } = linkWorld(t, { storage: { [`fpl_link_${ANA}`]: 'k' } });
  const saved = team();
  app.fplLink = { entryId: ANA, team: saved, lineup: saved.picks.map((p) => p.element) };
  app.renderFplLink();
  const before = world.$('.player-card[data-id="7"]');
  before.focus();
  app.renderFplLink();
  const after = world.document.activeElement;
  assert.notEqual(after, before);
  assert.equal(after.dataset.id, '7');
});
