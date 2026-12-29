import { LEAGUE_ID, LINK_STORE, logs } from './helpers/env.mjs';
import {
  ENTRY, NOW, UNKNOWN_KEY, assertRefused, createLinkWorld, fplLinkPublicConfig
} from './helpers/link-world.mjs';
import { GOOD_CODE, LOGIN_LIFETIME_S } from './helpers/fake-fpl.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { describe, test } from 'node:test';

function deferred() {
  let resolve;
  const promise = new Promise((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

describe('connect', () => {
  test('is offered in local dev, where links go to a file', () => {
    assert.equal(fplLinkPublicConfig().enabled, true);
  });

  test('refuses any league but the home one', async (t) => {
    const world = await createLinkWorld(t);
    assertRefused(await world.connectWith({ league_id: String(LEAGUE_ID + 1) }), 400, 'bad_request');
    assert.equal(world.fpl.calls.length, 0, 'FPL must not be asked');
  });

  for (const [name, fields, code] of [
    ['an address without a code', { url: 'https://draft.premierleague.com/en' }, 'bad_code'],
    ['an address where FPL reports an error', { url: 'https://draft.premierleague.com/#error=login_required' }, 'bad_code'],
    ['an empty address', { url: '' }, 'bad_request'],
    ['a malformed verifier', { verifier: 'short' }, 'bad_request']
  ]) {
    test(`refuses ${name} without spending a code`, async (t) => {
      const world = await createLinkWorld(t);
      assertRefused(await world.connectWith(fields), 400, code);
      assert.equal(world.fpl.tokenCalls(), 0);
    });
  }

  test('an expired or used code is reported as such', async (t) => {
    const world = await createLinkWorld(t);
    const res = await world.connectWith({ url: 'https://draft.premierleague.com/#code=BADCODE12' });
    assertRefused(res, 400, 'bad_code', /expired or was already used/);
  });

  test('broken JSON gets a JSON 400', async (t) => {
    const world = await createLinkWorld(t);
    assertRefused(await world.postRaw('/connect', '{broken'), 400, 'bad_request');
  });

  test('returns the entry and an opaque link key', async (t) => {
    const world = await createLinkWorld(t);
    const res = await world.connectWith({ entry_id: ENTRY });
    assert.equal(res.status, 200);
    assert.equal(res.body.entry_id, ENTRY);
    assert.equal(res.body.entry_name, 'First FC');
    assert.match(res.body.key, /^[A-Za-z0-9_-]{43}$/);
  });

  test('accepts the bare fragment and the bare code', async (t) => {
    const world = await createLinkWorld(t);
    assert.equal((await world.connectWith({ url: `#code=${GOOD_CODE}` })).status, 200);
    assert.equal((await world.connectWith({ url: GOOD_CODE })).status, 200);
  });

  test('asks FPL about the hinted entry first and stops there', async (t) => {
    const world = await createLinkWorld(t);
    const res = await world.connectWith({ entry_id: ENTRY });
    assert.deepEqual(res.body.diagnostics.probes, [{ entry_id: ENTRY, status: 200 }]);
  });

  test('finds the entry by probing the league when there is no hint', async (t) => {
    const world = await createLinkWorld(t);
    const res = await world.connectWith();
    assert.equal(res.body.entry_id, ENTRY);
    assert.deepEqual(res.body.diagnostics.probes, [
      { entry_id: 1002, status: 403 },
      { entry_id: ENTRY, status: 200 }
    ]);
  });

  test('an account with no team in the league is refused and nothing is stored', async (t) => {
    const world = await createLinkWorld(t);
    world.league.client.getLeagueDetails = async () => ({ league_entries: [{ entry_id: 1002 }] });
    assertRefused(await world.connectWith(), 404, 'no_entry');
    assert.equal(fs.existsSync(LINK_STORE), false);
  });

  test('diagnostics describe the tokens but never contain them', async (t) => {
    const world = await createLinkWorld(t);
    world.fpl.refreshTokenKind = 'jwt';
    const res = await world.connectWith({ entry_id: ENTRY });
    const { token, bootstrap_dynamic: bootstrap } = res.body.diagnostics;
    assert.equal(token.refresh.lifetime_s, LOGIN_LIFETIME_S);
    assert.equal(token.refresh.has_session, true);
    assert.equal(token.access.jwt, false);
    assert.deepEqual(bootstrap.keys, { entry: ['id'], watchlist: { array: 2, item_keys: 'number' } });
    assert.deepEqual(world.fpl.leakedIn(JSON.stringify(res.body)), []);
  });
});

describe('token store', () => {
  test('holds no plaintext token and no link key, and only the owner can read it', async (t) => {
    const world = await createLinkWorld(t);
    const key = await world.connect();
    assert.equal(world.fpl.issuedTokens.length, 2);
    assert.deepEqual(world.fpl.leakedIn(world.storeText()), []);
    assert.ok(!world.storeText().includes(key), 'link key in the store');
    assert.equal(fs.statSync(LINK_STORE).mode & 0o777, 0o600);
  });

  test('a store file that cannot be parsed is an error, never overwritten', async (t) => {
    const world = await createLinkWorld(t);
    fs.writeFileSync(LINK_STORE, '{ half a file');
    assert.equal((await world.connectWith()).status, 500);
    assert.equal(world.storeText(), '{ half a file');
  });
});

describe('token refresh', () => {
  test('a fresh token is used as it is', async (t) => {
    const world = await createLinkWorld(t);
    const res = await world.post('/team', { key: await world.connect() });
    assert.equal(res.status, 200);
    assert.equal(res.body.link.refreshed, false);
    assert.equal(res.body.link.refresh_count, 0);
    assert.ok(res.body.link.expires_in_s > 3000, `expires in ${res.body.link.expires_in_s}`);
  });

  test('a token within 90 seconds of running out is refreshed once, then reused', async (t) => {
    const world = await createLinkWorld(t);
    const key = await world.connect();
    world.clock.advance({ minutes: 58, seconds: 45 });

    let res = await world.post('/team', { key });
    assert.equal(res.status, 200);
    assert.equal(res.body.picks.length, 15);
    assert.equal(res.body.link.refreshed, true);
    assert.equal(res.body.link.refresh_count, 1);
    assert.equal(res.body.diagnostics.token.refresh_rotated, true, 'rotation is noticed');

    res = await world.post('/team', { key });
    assert.equal(res.body.link.refreshed, false);
    assert.equal(res.body.link.refresh_count, 1);
  });

  test('each refresh spends the token of the one before', async (t) => {
    const world = await createLinkWorld(t);
    const key = await world.connect();
    for (let count = 1; count <= 3; count++) {
      world.clock.advance({ hours: 1 });
      const res = await world.post('/team', { key });
      assert.equal(res.status, 200);
      assert.equal(res.body.link.refresh_count, count);
    }
  });

  test('an access token FPL rejects early is refreshed and the call repeated', async (t) => {
    const world = await createLinkWorld(t);
    const key = await world.connect();
    world.fpl.revokeAccess();
    const res = await world.post('/team', { key });
    assert.equal(res.status, 200);
    assert.equal(res.body.link.refreshed, true);
  });

  test('parallel calls on one instance share one refresh', async (t) => {
    const world = await createLinkWorld(t);
    const key = await world.connect();
    world.clock.advance({ hours: 1 });
    const before = world.fpl.tokenCalls();
    // Slow enough for the second call to arrive while the refresh is running
    world.fpl.beforeRefreshAnswer = () => new Promise((resolve) => setTimeout(resolve, 100));
    const both = await Promise.all([world.post('/team', { key }), world.post('/team', { key })]);
    assert.deepEqual(both.map((res) => res.status), [200, 200]);
    assert.equal(world.fpl.tokenCalls() - before, 1);
  });

  test('a refused refresh ends the link and says how long the login lived', async (t) => {
    const world = await createLinkWorld(t);
    const key = await world.connect();
    world.clock.advance({ hours: 14 });
    world.fpl.endLogin();

    const res = await world.post('/team', { key });
    assertRefused(res, 401, 'link_invalid');
    assert.equal(res.body.diagnostics.reason, 'Refresh token does not exist');
    assert.equal(res.body.diagnostics.hours_since_connect, 14);
    assert.equal(res.body.diagnostics.refresh_count, 0);

    assert.deepEqual(world.store().links, {});
    const again = await world.post('/team', { key });
    assertRefused(again, 401, 'link_invalid');
    assert.equal(again.body.diagnostics, undefined);
  });

  test('a login service outage keeps the link', async (t) => {
    let down = false;
    const world = await createLinkWorld(t, {
      alsoServe: ({ url }) => (down && url.endsWith('/as/token') ? { status: 503, data: 'maintenance' } : null)
    });
    const key = await world.connect();
    world.clock.advance({ hours: 1 });
    down = true;
    assertRefused(await world.post('/team', { key }), 502, 'upstream');
    down = false;
    assert.equal((await world.post('/team', { key })).status, 200);
  });
});

// Both instances load the same expiring link and both spend its refresh
// token. FPL accepts one. The loser must adopt the winner's tokens.
describe('two instances refreshing the same link', () => {
  async function startRace(t) {
    const world = await createLinkWorld(t);
    const other = await world.startSecondInstance();
    const key = await world.connect();
    world.clock.advance({ hours: 1 });
    return { world, key, run: () => [world.post('/team', { key }), other.post('/team', { key })] };
  }

  async function assertBothServed({ world, key }, calls) {
    const answers = await Promise.all(calls);
    assert.deepEqual(answers.map((res) => res.status), [200, 200], JSON.stringify(answers.map((r) => r.body.error)));
    assert.equal(world.fpl.tokenCalls(), 3, 'one connect and two refresh attempts, or there was no race');
    const after = await world.post('/team', { key });
    assert.equal(after.status, 200, 'the link survives');
    assert.equal(after.body.link.refresh_count, 1);
  }

  test('the winner has stored its tokens when the loser is refused', async (t) => {
    const race = await startRace(t);
    const loserArrived = deferred();
    const winnerDone = deferred();
    race.world.fpl.beforeRefreshAnswer = async ({ accepted }) => {
      if (accepted) return loserArrived.promise;
      loserArrived.resolve();
      return winnerDone.promise;
    };
    const calls = race.run();
    Promise.race(calls).then(winnerDone.resolve);
    await assertBothServed(race, calls);
  });

  test('a call that started before the other refresh adopts its tokens without a refresh', async (t) => {
    const slowCallSent = deferred();
    const releaseSlowCall = deferred();
    let holdNext = false;
    const world = await createLinkWorld(t, {
      alsoServe: async ({ url }) => {
        if (!holdNext || !url.endsWith('/my-team')) return;
        holdNext = false;
        slowCallSent.resolve();
        await releaseSlowCall.promise;
      }
    });
    const other = await world.startSecondInstance();
    const key = await world.connect();

    holdNext = true;
    const slowCall = world.post('/team', { key });
    await slowCallSent.promise;
    world.fpl.revokeAccess();
    assert.equal((await other.post('/team', { key })).status, 200);
    const before = world.fpl.tokenCalls();
    releaseSlowCall.resolve();

    const res = await slowCall;
    assert.equal(res.status, 200);
    assert.equal(res.body.link.refresh_count, 1);
    assert.equal(world.fpl.tokenCalls(), before, 'the old refresh token must not be sent again');
  });

  test('the loser is refused first and waits for the slow winner', async (t) => {
    const race = await startRace(t);
    const loserRefused = deferred();
    race.world.fpl.beforeRefreshAnswer = async ({ accepted }) => {
      if (!accepted) return loserRefused.resolve();
      await loserRefused.promise;
      // Long enough for the loser to have looked at the store and found nothing
      await new Promise((resolve) => setTimeout(resolve, 100));
    };
    await assertBothServed(race, race.run());
  });
});

describe('login history (local dev)', () => {
  test('records connect, refresh, end and disconnect, without tokens', async (t) => {
    const world = await createLinkWorld(t);
    const ending = await world.connect();
    world.clock.advance({ hours: 2 });
    await world.post('/team', { key: ending });
    world.clock.advance({ hours: 8 });
    world.fpl.endLogin();
    await world.post('/team', { key: ending });
    await world.post('/disconnect', { key: await world.connect() });

    const { events } = world.store();
    assert.deepEqual(events.map((e) => e.type), ['connect', 'refresh', 'ended', 'connect', 'disconnect']);
    assert.ok(events.every((e) => e.entry === ENTRY));
    const [, refresh, ended] = events;
    assert.equal(refresh.rotated, true);
    assert.equal(refresh.refresh_count, 1);
    assert.equal(refresh.hours_since_connect, 2);
    assert.equal(ended.reason, 'Refresh token does not exist');
    assert.equal(ended.hours_since_connect, 10);
    assert.equal(ended.hours_since_last_refresh, 8);
    assert.deepEqual(world.fpl.leakedIn(JSON.stringify(events)), []);
  });

  test('no token reaches the server log', async (t) => {
    const world = await createLinkWorld(t);
    logs.length = 0;
    const key = await world.connect();
    world.clock.advance({ hours: 1 });
    await world.post('/team', { key });
    world.clock.advance({ hours: 1 });
    world.fpl.endLogin();
    await world.post('/team', { key });
    assert.ok(logs.length > 0, 'nothing was logged, so this proves nothing');
    assert.deepEqual(world.fpl.leakedIn(logs.join('\n')), []);
  });
});

describe('link keys', () => {
  test('unknown, malformed and missing keys are refused', async (t) => {
    const world = await createLinkWorld(t);
    for (const key of [UNKNOWN_KEY, 'nope', undefined]) {
      assertRefused(await world.post('/team', { key }), 401, 'link_invalid');
    }
  });

  test('disconnect removes that link and leaves the others', async (t) => {
    const world = await createLinkWorld(t);
    const gone = await world.connect();
    const kept = await world.connect();
    const res = await world.post('/disconnect', { key: gone });
    assert.deepEqual(res, { status: 200, body: { ok: true } });
    assertRefused(await world.post('/team', { key: gone }), 401, 'link_invalid');
    assert.equal((await world.post('/team', { key: kept })).status, 200);
    assert.equal(Object.keys(world.store().links).length, 1);
  });

  test('the link status carries the end of the login when FPL states it', async (t) => {
    const world = await createLinkWorld(t);
    world.fpl.refreshTokenKind = 'jwt';
    const res = await world.post('/team', { key: await world.connect() });
    const statedMs = Date.parse(res.body.link.login_expires_at);
    const driftMs = statedMs - (Date.parse(NOW) + LOGIN_LIFETIME_S * 1000);
    assert.ok(driftMs >= 0 && driftMs < 60_000, res.body.link.login_expires_at);
  });
});
