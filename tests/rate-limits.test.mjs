// The limits of the public deployment. Requests here are refused by the
// routes' own checks (400) as long as they are within the limit, so nothing is
// computed for them.
import { logs } from './helpers/env.mjs';
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

process.env.VERCEL = '1';
// Connect FPL answers 503 before it counts anything unless it is configured
process.env.SUPABASE_URL = 'https://supabase.test';
process.env.SUPABASE_SERVICE_ROLE_KEY = 'service-role-key';
process.env.FPL_LINK_SECRET = 'link-secret-'.repeat(4);
const { ENTRY, LEAGUE_ID, startApp } = await import('./helpers/server-app.mjs');

let copies = 0;
const start = (t) => startApp(t, { instance: `limits${++copies}` });

/** Sends `count` requests a few at a time; returns how many got each status. */
async function send(request, count, path, options) {
  const statuses = {};
  for (let sent = 0; sent < count; sent += 25) {
    const batch = Array.from({ length: Math.min(25, count - sent) }, () => request(path, options));
    for (const { status } of await Promise.all(batch)) statuses[status] = (statuses[status] ?? 0) + 1;
  }
  return statuses;
}

const BAD_LEAGUE = '/api/league/abc/info';

describe('each kind of request has its own allowance', () => {
  for (const [name, limit, path, options, refusal] of [
    ['anything', 100, BAD_LEAGUE, {}, /^Too many requests, please/],
    ['live team', 600, '/api/league/abc/live/1', {}, /^Too many requests, please/],
    ['player cards', 150, '/api/player/abc/card', {}, /player cards/],
    ['player cards by code', 150, '/api/player/by-code/abc/card', {}, /player cards/],
    ['season race', 30, '/api/league/abc/story', {}, /this endpoint/],
    ['connect attempts', 10, '/api/fpl/connect', { method: 'POST', json: {} }, /connect attempts/],
    ['team saves', 40, '/api/fpl/team/save', { method: 'POST', json: {} }, /Too many changes/]
  ]) {
    test(`${name}: ${limit} in 15 minutes`, async (t) => {
      const { request } = await start(t);
      const statuses = await send(request, limit, path, options);
      assert.equal(statuses[429], undefined, 'refused within the limit');
      const over = await request(path, options);
      assert.equal(over.status, 429);
      assert.match(over.body.error, refusal);
    });
  }

  test('bench, transactions, monthly and predictions share 30', async (t) => {
    const { request } = await start(t);
    for (const [route, count] of [['bench', 8], ['transactions', 8], ['monthly', 7], ['predictions', 7]]) {
      assert.deepEqual(await send(request, count, `/api/league/abc/${route}`), { 400: count });
    }
    for (const route of ['bench', 'transactions', 'monthly', 'predictions']) {
      assert.equal((await request(`/api/league/abc/${route}`)).status, 429, route);
    }
    assert.equal((await request('/api/league/abc/story')).status, 400, 'the race is not affected');
  });

  test('saving waivers and signing free agents count as team saves', async (t) => {
    const { request } = await start(t);
    await send(request, 40, '/api/fpl/team/save', { method: 'POST', json: {} });
    for (const path of ['/api/fpl/waivers/save', '/api/fpl/free-agent']) {
      assert.equal((await request(path, { method: 'POST', json: {} })).status, 429, path);
    }
    assert.notEqual((await request('/api/fpl/team', { method: 'POST', json: {} })).status, 429, 'reading is not a change');
  });
});

describe('what does not use up the general allowance', () => {
  test('watching live and opening player cards', async (t) => {
    const { request } = await start(t);
    await send(request, 120, '/api/league/abc/live/1');
    await send(request, 120, '/api/player/abc/card');
    assert.equal((await request(BAD_LEAGUE)).status, 400);
  });

  test('and they keep working after it is gone', async (t) => {
    const { request } = await start(t);
    await send(request, 101, BAD_LEAGUE);
    assert.equal((await request(BAD_LEAGUE)).status, 429);
    assert.equal((await request(`/api/league/${LEAGUE_ID}/live/${ENTRY}`)).status, 200);
    assert.equal((await request('/api/player/abc/card')).status, 400);
    assert.equal((await request('/')).status, 200, 'the page is not an API request');
  });

  test('a request that only mentions /live/ does count', async (t) => {
    const { request } = await start(t);
    await send(request, 100, BAD_LEAGUE);
    for (const path of [`${BAD_LEAGUE}?x=/live/`, `${BAD_LEAGUE}?x=/api/league/1/live/`, '/api/games/live/1']) {
      assert.equal((await request(path)).status, 429, path);
    }
  });
});

test('the answer says what is left', async (t) => {
  const { request } = await start(t);
  const { headers } = await request(BAD_LEAGUE);
  assert.equal(headers.get('ratelimit-limit'), '100');
  assert.equal(headers.get('ratelimit-remaining'), '99');
  assert.equal(headers.get('x-ratelimit-limit'), null);
});

// Vercel sends one hop: X-Forwarded-For with the visitor's address, and the
// newer Forwarded header next to it
const from = (ip) => ({ headers: { 'x-forwarded-for': ip, forwarded: `for=${ip};proto=https` } });

test('two visitors behind the proxy have separate allowances', async (t) => {
  const { request } = await start(t);
  await send(request, 31, '/api/league/abc/story', from('203.0.113.1'));
  assert.equal((await request('/api/league/abc/story', from('203.0.113.1'))).status, 429);
  assert.equal((await request('/api/league/abc/story', from('203.0.113.2'))).status, 400);
});

test('an address the visitor adds himself does not give him a new allowance', async (t) => {
  const { request } = await start(t);
  await send(request, 31, '/api/league/abc/story', from('203.0.113.1'));
  assert.equal((await request('/api/league/abc/story', from('198.51.100.7, 203.0.113.1'))).status, 429);
});

test('the rate limiter has nothing to complain about behind the proxy', async (t) => {
  const { request } = await start(t);
  const before = logs.length;
  await request(BAD_LEAGUE, from('203.0.113.1'));
  await request('/api/league/abc/story', from('2001:db8::1'));
  await request('/api/league/abc/story');
  assert.deepEqual(logs.slice(before), []);
});
