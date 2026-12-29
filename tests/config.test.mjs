import { importServer } from './helpers/env.mjs';
import { serveUpstream } from './helpers/network.mjs';
import axios from 'axios';
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

let instance = 0;

/** config.js reads the environment when it is loaded. */
async function configWith(t, env) {
  const names = ['LEAGUE_ID', 'PORT', 'SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY', 'VAPID_PUBLIC_KEY', 'FPL_LINK_SECRET'];
  const before = Object.fromEntries(names.map((name) => [name, process.env[name]]));
  t.after(() => {
    for (const name of names) {
      if (before[name] === undefined) delete process.env[name];
      else process.env[name] = before[name];
    }
  });
  for (const name of names) delete process.env[name];
  Object.assign(process.env, env);
  return (await importServer('config.js', { instance: ++instance })).config;
}

describe('settings', () => {
  test('without any environment: the home league, port 5050, optional features off', async (t) => {
    const config = await configWith(t, {});
    assert.equal(config.LEAGUE_ID, '390');
    assert.equal(config.PORT, 5050);
    assert.equal(config.FPL_LINK_SECRET, '');
    assert.equal(config.pushConfigured(), false);
    assert.match(config.VAPID_PUBLIC_KEY, /^[\w-]{80,}$/);
  });

  test('the environment wins', async (t) => {
    const config = await configWith(t, {
      LEAGUE_ID: '77', PORT: '6001', VAPID_PUBLIC_KEY: 'other-key', FPL_LINK_SECRET: 'secret'
    });
    assert.deepEqual(
      [config.LEAGUE_ID, config.PORT, config.VAPID_PUBLIC_KEY, config.FPL_LINK_SECRET],
      ['77', 6001, 'other-key', 'secret']
    );
  });

  test('push needs both the address and the key of Supabase', async (t) => {
    const url = { SUPABASE_URL: 'https://supabase.test' };
    const key = { SUPABASE_SERVICE_ROLE_KEY: 'service-role' };
    assert.equal((await configWith(t, url)).pushConfigured(), false);
    assert.equal((await configWith(t, key)).pushConfigured(), false);
    assert.equal((await configWith(t, { ...url, ...key })).pushConfigured(), true);
  });
});

describe('Supabase requests', async () => {
  // supabase.js uses the first copy of config.js, loaded here
  process.env.SUPABASE_URL = 'https://supabase.test';
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'service-role';
  const { supabaseRest } = await importServer('supabase.js');

  function capture(t, status = 200) {
    const seen = [];
    serveUpstream(t, (request) => {
      seen.push(request);
      return { status, data: [{ id: 1 }] };
    });
    const id = axios.interceptors.request.use((config) => {
      seen.timeout = config.timeout;
      return config;
    });
    t.after(() => axios.interceptors.request.eject(id));
    return seen;
  }

  test('a read by default, signed with the service key', async (t) => {
    const seen = capture(t);
    const res = await supabaseRest('things?id=eq.1');
    assert.deepEqual(res.data, [{ id: 1 }]);
    const [{ method, url, headers, body }] = seen;
    assert.deepEqual([method, url, body], ['GET', 'https://supabase.test/rest/v1/things?id=eq.1', undefined]);
    assert.equal(headers.apikey, 'service-role');
    assert.equal(headers.Authorization, 'Bearer service-role');
    assert.equal(seen.timeout, 10000, 'a hanging database does not hang the page');
  });

  test('a write sends JSON and replaces a row with the same key', async (t) => {
    const seen = capture(t);
    await supabaseRest('things?on_conflict=id', { method: 'POST', body: { id: 1, name: 'x' } });
    const [{ method, headers, body }] = seen;
    assert.equal(method, 'POST');
    assert.deepEqual(body, { id: 1, name: 'x' });
    assert.equal(headers['Content-Type'], 'application/json');
    assert.equal(headers.Prefer, 'resolution=merge-duplicates,return=minimal');
  });

  test('a refusal is an error', async (t) => {
    capture(t, 409);
    await assert.rejects(supabaseRest('things'), (e) => e.response.status === 409);
  });
});
