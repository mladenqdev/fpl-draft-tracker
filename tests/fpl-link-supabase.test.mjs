// The same router with the store it uses in production: the fpl_links table.
import { LINK_STORE, importServer } from './helpers/env.mjs';
import { GOOD_CODE } from './helpers/fake-fpl.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';

process.env.SUPABASE_URL = 'https://supabase.test';
process.env.SUPABASE_SERVICE_ROLE_KEY = 'service-role';
process.env.FPL_LINK_SECRET = 's'.repeat(32);
const { ENTRY, assertRefused, createLinkWorld, fplLinkPublicConfig } = await import('./helpers/link-world.mjs');
const { config } = await importServer('config.js');

// Just enough PostgREST for the queries fpl-link.js sends
function createLinksTable() {
  const table = {
    rows: new Map(),
    failNext: { GET: 0, POST: 0 },
    failed: 0,
    handle({ method, url, body }) {
      const { host, pathname, searchParams } = new URL(url);
      if (host !== 'supabase.test' || pathname !== '/rest/v1/fpl_links') return null;
      if (table.failNext[method] > 0) {
        table.failNext[method] -= 1;
        table.failed += 1;
        return { status: 500, data: { message: 'database down' } };
      }
      if (method === 'POST') {
        table.rows.set(body.key_hash, body);
        return { status: 201, data: null };
      }
      const wanted = (name) => searchParams.get(name)?.replace(/^eq\./, '');
      const row = table.rows.get(wanted('key_hash'));
      if (method === 'GET') return { status: 200, data: row ? [row] : [] };
      if (row && (!searchParams.has('updated_at') || wanted('updated_at') === row.updated_at)) {
        table.rows.delete(row.key_hash);
      }
      return { status: 204, data: null };
    }
  };
  return table;
}

async function createWorld(t) {
  const table = createLinksTable();
  return { table, world: await createLinkWorld(t, { alsoServe: table.handle }) };
}

test('connect, refresh and disconnect live in the table, encrypted, and never in a file', async (t) => {
  const { table, world } = await createWorld(t);
  const key = await world.connect();
  const [row] = table.rows.values();
  assert.equal(row.entry_id, ENTRY);
  const connectedAs = row.sealed;

  world.clock.advance({ hours: 1 });
  const res = await world.post('/team', { key });
  assert.equal(res.status, 200);
  assert.equal(res.body.link.refresh_count, 1);
  const stored = JSON.stringify([...table.rows.values()]);
  assert.ok(!stored.includes(connectedAs), 'the refreshed tokens replace the old ones');
  assert.deepEqual(world.fpl.leakedIn(stored), []);
  assert.ok(!stored.includes(key));

  await world.post('/disconnect', { key });
  assert.equal(table.rows.size, 0);
  assert.equal(fs.existsSync(LINK_STORE), false);
});

test('an unreachable database is reported before the one-time code is spent', async (t) => {
  const { table, world } = await createWorld(t);
  table.failNext.GET = 1;
  assertRefused(await world.connectWith({ url: `#code=${GOOD_CODE}` }), 503, 'storage');
  assert.equal(world.fpl.tokenCalls(), 0);
});

test('refreshed tokens are written again when the first write fails', async (t) => {
  const { table, world } = await createWorld(t);
  const key = await world.connect();
  world.clock.advance({ hours: 1 });
  table.failNext.POST = 1;
  assert.equal((await world.post('/team', { key })).status, 200);
  assert.equal(table.failed, 1);

  world.clock.advance({ hours: 1 });
  const next = await world.post('/team', { key });
  assert.equal(next.status, 200, 'losing the write would have ended the login here');
  assert.equal(next.body.link.refresh_count, 2);
});

test('a login FPL has ended is removed from the table', async (t) => {
  const { table, world } = await createWorld(t);
  const key = await world.connect();
  world.clock.advance({ hours: 1 });
  world.fpl.endLogin();
  assertRefused(await world.post('/team', { key }), 401, 'link_invalid');
  assert.equal(table.rows.size, 0);
});

test('a secret under 32 characters does not open the table', async (t) => {
  const { table, world } = await createWorld(t);
  const secret = config.FPL_LINK_SECRET;
  t.after(() => {
    config.FPL_LINK_SECRET = secret;
  });
  config.FPL_LINK_SECRET = 's'.repeat(31);
  await world.connect();
  assert.equal(table.rows.size, 0);
  assert.equal(Object.keys(world.store().links).length, 1, 'local development falls back to its file');

  // On the deployment there is no file, so the feature is off
  process.env.VERCEL = '1';
  t.after(() => delete process.env.VERCEL);
  const deployed = await importServer('fpl-link.js', { instance: 'deployed' });
  assert.equal(deployed.fplLinkPublicConfig().enabled, false);
  config.FPL_LINK_SECRET = 's'.repeat(32);
  assert.equal(deployed.fplLinkPublicConfig().enabled, true);
  assert.equal(fplLinkPublicConfig().enabled, true);
});
