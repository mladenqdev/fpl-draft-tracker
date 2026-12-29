// Push subscriptions and /api/config on a fully configured deployment, with
// Supabase faked.
import './helpers/env.mjs';
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

process.env.VERCEL = '1';
process.env.SUPABASE_URL = 'https://supabase.test';
process.env.SUPABASE_SERVICE_ROLE_KEY = 'service-role-key';
process.env.FPL_LINK_SECRET = 'link-secret-'.repeat(4);
process.env.VAPID_PUBLIC_KEY = 'vapid-public';
const { ENTRY, LEAGUE_ID, startApp } = await import('./helpers/server-app.mjs');
const { importServer } = await import('./helpers/env.mjs');
const { config } = await importServer('config.js');

const ROUTE = '/api/push/subscribe';
const subscription = { endpoint: 'https://push.test/send/a b?c=1&d=2', keys: { p256dh: 'p', auth: 'a' } };

async function start(t) {
  const supabase = { calls: [], down: false };
  const app = await startApp(t, {
    also: (request) => {
      if (!request.url.startsWith('https://supabase.test/')) return undefined;
      supabase.calls.push(request);
      return supabase.down ? { status: 500, data: { message: 'database is down' } } : { status: 201, data: '' };
    }
  });
  return { ...app, supabase, send: (method, json) => app.request(ROUTE, { method, json }) };
}

/** Push without Supabase settings, as in a fork or in local development. */
function withoutSupabase(t) {
  const { SUPABASE_SERVICE_ROLE_KEY } = config;
  config.SUPABASE_SERVICE_ROLE_KEY = '';
  t.after(() => {
    config.SUPABASE_SERVICE_ROLE_KEY = SUPABASE_SERVICE_ROLE_KEY;
  });
}

describe('subscribing', () => {
  test('saves the device with the team it follows', async (t) => {
    const { send, supabase } = await start(t);
    const res = await send('POST', { subscription, entry_id: String(ENTRY) });
    assert.deepEqual([res.status, res.body], [200, { ok: true }]);
    const [{ method, url, body, headers }] = supabase.calls;
    assert.equal(method, 'POST');
    assert.equal(url, 'https://supabase.test/rest/v1/push_subscriptions?on_conflict=endpoint');
    assert.deepEqual(body, { endpoint: subscription.endpoint, subscription, league_id: LEAGUE_ID, entry_id: ENTRY });
    assert.match(headers.Prefer, /merge-duplicates/, 'a second subscribe moves the device to another team');
  });

  test('an incomplete request is refused and nothing is saved', async (t) => {
    const { send, supabase } = await start(t);
    for (const body of [{}, { subscription }, { entry_id: 1 }, { subscription: {}, entry_id: 1 }, { subscription, entry_id: 'abc' }]) {
      const res = await send('POST', body);
      assert.deepEqual([res.status, res.body], [400, { error: 'Invalid subscription payload' }], JSON.stringify(body));
    }
    assert.equal(supabase.calls.length, 0);
  });

  test('a team id that cannot exist is refused', async (t) => {
    const { send, supabase } = await start(t);
    for (const entry_id of [0, -5, '5abc', 1.5, null]) {
      assert.equal((await send('POST', { subscription, entry_id })).status, 400, String(entry_id));
    }
    assert.equal(supabase.calls.length, 0);
  });

  test('a body that is not JSON is a client error', async (t) => {
    const { request, supabase } = await start(t);
    assert.equal((await request(ROUTE, { method: 'POST', body: '{broken' })).status, 400);
    assert.equal(supabase.calls.length, 0);
  });

  test('a database error is reported without its details', async (t) => {
    const { send, supabase } = await start(t);
    supabase.down = true;
    const res = await send('POST', { subscription, entry_id: ENTRY });
    assert.deepEqual([res.status, res.body], [502, { error: 'Failed to save subscription' }]);
  });
});

describe('unsubscribing', () => {
  test('removes exactly this device', async (t) => {
    const { send, supabase } = await start(t);
    const res = await send('DELETE', { endpoint: subscription.endpoint });
    assert.deepEqual([res.status, res.body], [200, { ok: true }]);
    const [{ method, url }] = supabase.calls;
    assert.equal(method, 'DELETE');
    const { pathname, searchParams } = new URL(url);
    assert.equal(pathname, '/rest/v1/push_subscriptions');
    // Unescaped, the & would add a filter and drop part of the address
    assert.deepEqual([...searchParams], [['endpoint', `eq.${subscription.endpoint}`]]);
  });

  test('needs to know the device', async (t) => {
    const { send, supabase } = await start(t);
    const res = await send('DELETE', {});
    assert.deepEqual([res.status, res.body], [400, { error: 'Missing endpoint' }]);
    assert.equal(supabase.calls.length, 0);
  });

  test('a database error is reported without its details', async (t) => {
    const { send, supabase } = await start(t);
    supabase.down = true;
    const res = await send('DELETE', { endpoint: subscription.endpoint });
    assert.deepEqual([res.status, res.body], [502, { error: 'Failed to remove subscription' }]);
  });
});

test('without Supabase both say push is not configured', async (t) => {
  withoutSupabase(t);
  const { send, get, supabase } = await start(t);
  for (const [method, body] of [['POST', { subscription, entry_id: ENTRY }], ['DELETE', { endpoint: subscription.endpoint }]]) {
    const res = await send(method, body);
    assert.deepEqual([res.status, res.body], [503, { error: 'Push not configured' }], method);
  }
  assert.equal(supabase.calls.length, 0);
  assert.equal((await get('/api/config')).body.push_enabled, false);
});

test('/api/config tells the browser what it needs and no secret', async (t) => {
  const { get } = await start(t);
  const { status, body, text } = await get('/api/config');
  assert.equal(status, 200);
  assert.equal(body.league_id, String(LEAGUE_ID));
  assert.equal(body.home_league_id, String(LEAGUE_ID));
  assert.equal(body.vapid_public_key, 'vapid-public');
  assert.equal(body.push_enabled, true);
  assert.equal(body.fpl_link.enabled, true);
  assert.deepEqual(Object.keys(body).sort(), ['fpl_link', 'home_league_id', 'league_id', 'push_enabled', 'vapid_public_key']);
  for (const secret of ['service-role-key', 'link-secret', 'supabase']) assert.ok(!text.includes(secret), secret);
});
