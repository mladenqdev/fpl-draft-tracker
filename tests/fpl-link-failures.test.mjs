// What a connected manager sees when FPL, its login service or the local store
// misbehaves. The other fpl-link files cover the normal paths.
import { LINK_STORE, importServer } from './helpers/env.mjs';
import { GOOD_CODE } from './helpers/fake-fpl.mjs';
import { BENCH, ENTRY, STARTING, assertRefused, createLinkWorld } from './helpers/link-world.mjs';
import { skipWaits } from './helpers/server-upstream.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { describe, test } from 'node:test';

const { cache } = await importServer('cache.js');

const TOKEN = 'POST /as/token';
const MY_TEAM = `GET /entry/${ENTRY}/my-team`;
const SAVE_TEAM = `POST /entry/${ENTRY}/my-team`;
const TRANSACTIONS = `GET /draft/entry/${ENTRY}/transactions`;
const WAIVERS = `POST /draft/entry/${ENTRY}/waivers`;
const FREE_AGENCY = `POST /draft/entry/${ENTRY}/free-agency`;

/**
 * A connected manager plus `answer(call, reply)`: from then on FPL answers
 * that call with `reply`, 'offline' meaning no answer at all.
 */
async function setup(t, { connect = true } = {}) {
  const replies = new Map();
  const world = await createLinkWorld(t, {
    alsoServe: ({ method, url }) => {
      const reply = replies.get(`${method} ${new URL(url).pathname.replace(/^\/api/, '')}`);
      if (reply === 'offline') throw new Error('socket hang up');
      return reply;
    }
  });
  const key = connect ? await world.connect() : null;
  return { world, key, answer: (call, reply) => replies.set(call, reply) };
}
const team = { starting: STARTING, bench: BENCH };
const claims = [{ element_in: 16, element_out: 11 }];
function openFreeAgency(world) {
  world.league.game.waivers_processed = true;
}

describe('connecting', () => {
  test('the login service cannot be reached', async (t) => {
    const { world, answer } = await setup(t, { connect: false });
    answer(TOKEN, 'offline');
    assertRefused(await world.connectWith(), 502, 'upstream', /login service/);
  });

  test('a success without a token is not a login', async (t) => {
    const { world, answer } = await setup(t, { connect: false });
    answer(TOKEN, { status: 200, data: { token_type: 'Bearer' } });
    assertRefused(await world.connectWith(), 502, 'upstream', /200/);
    assert.equal(fs.existsSync(LINK_STORE), false);
  });

  test('a page instead of JSON from the login service', async (t) => {
    const { world, answer } = await setup(t, { connect: false });
    answer(TOKEN, { status: 503, data: '<html>maintenance</html>' });
    assertRefused(await world.connectWith(), 502, 'upstream', /503/);
  });

  for (const [name, url, code] of [
    ['a code cut short', `https://draft.premierleague.com/#code=${GOOD_CODE.slice(0, 4)}`, 'bad_request'],
    ['a code with broken escapes', 'https://draft.premierleague.com/#code=BROKEN%ZZCODE', 'bad_code']
  ]) {
    test(`${name} is refused`, async (t) => {
      const { world } = await setup(t, { connect: false });
      assertRefused(await world.connectWith({ url }), 400, code);
    });
  }

  test('the extra look at the account may fail without losing the login', async (t) => {
    for (const reply of ['offline', { status: 500, data: null }]) {
      const { world, answer } = await setup(t, { connect: false });
      answer('GET /bootstrap-dynamic', reply);
      const res = await world.connectWith();
      assert.equal(res.status, 200);
      assert.equal(res.body.entry_id, ENTRY);
    }
  });
});

describe('an existing connection', () => {
  test('a stored login that cannot be decrypted counts as not connected', async (t) => {
    const { world, key } = await setup(t);
    const store = world.store();
    const [row] = Object.values(store.links);
    row.sealed = `${row.sealed.slice(0, -6)}AAAAAA`;
    fs.writeFileSync(LINK_STORE, JSON.stringify(store));
    assertRefused(await world.post('/team', { key }), 401, 'link_invalid');
  });

  test('a login rewritten while FPL refuses the old one is not deleted', async (t) => {
    const { world, key } = await setup(t);
    world.clock.advance({ hours: 1 });
    world.fpl.endLogin();
    // Another local process stores a row this one cannot read, so it does not
    // learn the new version and still holds the old one when it cleans up
    let rewritten;
    world.fpl.beforeRefreshAnswer = async () => {
      const store = world.store();
      const [keyHash] = Object.keys(store.links);
      rewritten = { ...store.links[keyHash], sealed: 'x'.repeat(80), updated_at: new Date().toISOString() };
      store.links[keyHash] = rewritten;
      fs.writeFileSync(LINK_STORE, JSON.stringify(store));
    };
    assertRefused(await world.post('/team', { key }), 401, 'link_invalid', /expired/);
    assert.deepEqual(Object.values(world.store().links), [rewritten]);
  });

  test('a login FPL has ended is deleted when nobody rewrote it', async (t) => {
    const { world, key } = await setup(t);
    world.clock.advance({ hours: 1 });
    world.fpl.endLogin();
    assertRefused(await world.post('/team', { key }), 401, 'link_invalid', /expired/);
    assert.deepEqual(world.store().links, {});
  });

  test('without a refresh token it ends when the access token does', async (t) => {
    const { world, answer } = await setup(t, { connect: false });
    answer(TOKEN, { status: 200, data: { access_token: 'ONLY-ACCESS', expires_in: 3600 } });
    answer(MY_TEAM, { status: 200, data: { picks: world.fpl.picks } });
    answer('GET /bootstrap-dynamic', { status: 200, data: {} });
    const { key } = (await world.connectWith({ entry_id: ENTRY })).body;
    assert.equal((await world.post('/team', { key })).status, 200);
    world.clock.advance({ hours: 1 });
    assertRefused(await world.post('/team', { key }), 401, 'link_invalid', /expired/);
  });

  test('a refresh that brings no new refresh token keeps the old one', async (t) => {
    const { world, key, answer } = await setup(t);
    answer(TOKEN, { status: 200, data: { access_token: 'SECOND-ACCESS', expires_in: 3600 } });
    answer(MY_TEAM, { status: 200, data: { picks: world.fpl.picks } });
    world.clock.advance({ hours: 1 });
    assert.equal((await world.post('/team', { key })).body.link.refresh_count, 1);

    answer(TOKEN, undefined);
    answer(MY_TEAM, undefined);
    world.clock.advance({ hours: 1 });
    const res = await world.post('/team', { key });
    assert.equal(res.status, 200, 'FPL accepted the first refresh token');
    assert.equal(res.body.link.refresh_count, 2);
  });

  test('the request is still answered when the new tokens cannot be written', async (t) => {
    const { world, key } = await setup(t);
    const before = world.storeText();
    // A folder in the place of the temporary file makes every write fail
    const blocked = `${LINK_STORE}.${process.pid}.tmp`;
    fs.mkdirSync(blocked);
    t.after(() => fs.rmSync(blocked, { recursive: true, force: true }));
    const waits = skipWaits(t, [300, 900]);
    world.clock.advance({ hours: 1 });
    const res = await world.post('/team', { key });
    assert.equal(res.status, 200);
    assert.equal(res.body.link.refreshed, true);
    assert.deepEqual(waits, [300, 900], 'two more attempts, a moment apart');
    assert.equal(world.storeText(), before);
  });

  test('disconnecting a device that was never connected is fine', async (t) => {
    const { world } = await setup(t);
    for (const key of [undefined, 'short', 'x'.repeat(43)]) {
      assert.deepEqual(await world.post('/disconnect', { key }), { status: 200, body: { ok: true } });
    }
    assert.equal(Object.keys(world.store().links).length, 1);
  });

  test('an unexpected error is a 500 that does not say what broke', async (t) => {
    const { world, key } = await setup(t);
    world.league.client.getGameStatus = async () => {
      throw new Error('internal detail');
    };
    const res = await world.post('/team', { key });
    assertRefused(res, 500, 'server');
    assert.ok(!JSON.stringify(res.body).includes('internal detail'));
  });
});

describe('the team', () => {
  test('FPL cannot be reached, or answers something else', async (t) => {
    const { world, key, answer } = await setup(t);
    answer(MY_TEAM, 'offline');
    assertRefused(await world.post('/team', { key }), 502, 'upstream', /Could not reach FPL/);
    for (const reply of [{ status: 500, data: null }, { status: 200, data: '<html>' }, { status: 200, data: {} }]) {
      answer(MY_TEAM, reply);
      assertRefused(await world.post('/team', { key }), 502, 'upstream', /load your team/);
    }
  });

  test('without expected points it still loads', async (t) => {
    const { world, key } = await setup(t);
    world.league.client.getEpNextByCode = async () => {
      throw new Error('timeout');
    };
    const { status, body } = await world.post('/team', { key });
    assert.equal(status, 200);
    assert.ok(body.picks.every((p) => p.ep_next === null));
  });

  test('a refused save is reported with the reason FPL gives', async (t) => {
    const { world, key, answer } = await setup(t);
    answer(SAVE_TEAM, { status: 400, data: { detail: 'The deadline has passed.' } });
    assertRefused(await world.post('/team/save', { key, ...team }), 502, 'upstream', /save your team \(400\): The deadline has passed\./);
    answer(SAVE_TEAM, { status: 400, data: { odd: true } });
    assertRefused(await world.post('/team/save', { key, ...team }), 502, 'upstream', /save your team \(400\)\.$/);
  });

  test('a player missing from the cached list is looked up again next time', async (t) => {
    const { world, key } = await setup(t);
    world.league.elements = world.league.elements.filter((p) => p.id !== 11);
    cache.set('bootstrap:static', { old: true }, 60);
    assertRefused(await world.post('/team/save', { key, ...team }), 502, 'upstream', /out of date/);
    assert.equal(cache.get('bootstrap:static'), undefined);
    assert.equal(world.fpl.posts.length, 0);
  });
});

describe('waivers and free agents', () => {
  test('the waiver list cannot be loaded', async (t) => {
    const { world, key, answer } = await setup(t);
    for (const reply of [{ status: 500, data: null }, { status: 200, data: '<html>' }]) {
      answer(TRANSACTIONS, reply);
      assertRefused(await world.post('/transactions', { key }), 502, 'upstream', /load your waivers/);
    }
  });

  test('a waiver list without the squad takes it from the team', async (t) => {
    const { world, key, answer } = await setup(t);
    answer(TRANSACTIONS, { status: 200, data: { picks: [], waivers: null } });
    const { status, body } = await world.post('/transactions', { key });
    assert.equal(status, 200);
    assert.deepEqual(body.squad.map((p) => p.element), [...STARTING, ...BENCH]);
    assert.deepEqual([body.claims, body.processed], [[], []]);
  });

  test('claims refused without a reason', async (t) => {
    const { world, key, answer } = await setup(t);
    answer(WAIVERS, { status: 400, data: null });
    assertRefused(await world.post('/waivers/save', { key, claims }), 400, 'invalid_claims', /no reason given/);
  });

  test('claims that were sent but cannot be read back are not reported as saved', async (t) => {
    const { world, key, answer } = await setup(t);
    answer(TRANSACTIONS, { status: 500, data: null });
    assertRefused(await world.post('/waivers/save', { key, claims }), 502, 'upstream', /confirm your claims/);
    assert.equal(world.fpl.posts.length, 1);
  });

  test('a signing refused for another reason than a taken player', async (t) => {
    const { world, key, answer } = await setup(t);
    openFreeAgency(world);
    answer(FREE_AGENCY, { status: 400, data: { detail: 'Too many players from this club.' } });
    assertRefused(await world.post('/free-agent', { key, ...claims[0] }), 400, 'invalid_claims', /refused the signing: Too many/);
    answer(FREE_AGENCY, { status: 500, data: null });
    assertRefused(await world.post('/free-agent', { key, ...claims[0] }), 502, 'upstream', /sign the player/);
  });

  test('a signing drops the cached ownership, a refused one too', async (t) => {
    const { world, key, answer } = await setup(t);
    openFreeAgency(world);
    const keys = ['league:4242:element-status', 'league:4242:transactions:raw', 'league:4242:transactions', 'players:data:4242'];
    for (const reply of [{ status: 400, data: null }, undefined]) {
      for (const name of keys) cache.set(name, { old: true }, 60);
      answer(FREE_AGENCY, reply);
      await world.post('/free-agent', { key, ...claims[0] });
      assert.deepEqual(keys.map((name) => cache.get(name)), keys.map(() => undefined));
    }
  });

  test('free agents are listed without expected points when those are down', async (t) => {
    const { world } = await setup(t);
    world.league.client.getEpNextByCode = async () => {
      throw new Error('timeout');
    };
    const { status, body } = await world.get('/free-agents/4242');
    assert.equal(status, 200);
    assert.ok(body.players.length > 0 && body.players.every((p) => p.ep_next === 0));
  });
});
