// The app as `npm start` runs it. Loading it opens the port, so listen() is
// watched instead of carried out.
import { importServer, logs } from './helpers/env.mjs';
import './helpers/network.mjs';
import net from 'node:net';
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

process.env.PORT = '6123';
const listened = [];
const realListen = net.Server.prototype.listen;
net.Server.prototype.listen = function listen(port, host, ready) {
  listened.push([port, host]);
  ready?.();
  return this;
};
await importServer('index.js');
net.Server.prototype.listen = realListen;

const { DRAFT, ENTRY, FPL, startApp } = await import('./helpers/server-app.mjs');

test('starting the app opens the configured port and says where it is', () => {
  assert.deepEqual(listened, [[6123, '0.0.0.0']]);
  assert.ok(logs.some((line) => line.includes('http://localhost:6123')));
  assert.ok(logs.includes('Server running on port 6123'));
});

test('no rate limits while developing', async (t) => {
  const { get, request } = await startApp(t);
  for (const [path, count] of [['/api/league/abc/story', 35], ['/api/league/abc/bench', 35], ['/api/league/abc/info', 40]]) {
    for (let i = 0; i < count; i++) assert.equal((await get(path)).status, 400, path);
  }
  for (let i = 0; i < 12; i++) {
    assert.notEqual((await request('/api/fpl/connect', { method: 'POST', json: {} })).status, 429);
  }
});

describe('development routes', () => {
  test('cache statistics', async (t) => {
    const { get } = await startApp(t);
    await get('/api/gameweek/current');
    const { status, body } = await get('/api/cache/stats');
    assert.equal(status, 200);
    assert.deepEqual(body.keyList.sort(), ['game:last-good', 'game:status']);
  });

  test('the raw live feed and fixtures', async (t) => {
    const { get, upstream } = await startApp(t);
    assert.deepEqual((await get('/api/debug/event/2/live')).body, upstream.answers[`${DRAFT}/event/2/live`]);
    assert.deepEqual((await get('/api/debug/fixtures')).body, upstream.answers[`${FPL}/fixtures/`]);
  });

  test('a lineup with a summary, which does not end up in the cached copy', async (t) => {
    const { get, cache } = await startApp(t);
    const { body } = await get(`/api/debug/entry/${ENTRY}/event/2`);
    assert.equal(body._debug.total_picks, 15);
    assert.deepEqual(body._debug.bench_picks.map((p) => p.position), [12, 13, 14, 15]);
    assert.equal(cache.get(`entry:${ENTRY}:event:2`)._debug, undefined);
  });

  test('refuse bad ids', async (t) => {
    const { get } = await startApp(t);
    for (const path of ['/api/debug/event/0/live', '/api/debug/event/39/live', '/api/debug/entry/abc/event/2', `/api/debug/entry/${ENTRY}/event/99`]) {
      assert.equal((await get(path)).status, 400, path);
    }
  });

  test('pass on that FPL is down', async (t) => {
    const { get, upstream } = await startApp(t);
    for (const url of Object.keys(upstream.answers)) upstream.down.add(url);
    for (const path of ['/api/debug/event/2/live', '/api/debug/fixtures', `/api/debug/entry/${ENTRY}/event/2`]) {
      assert.equal((await get(path)).status, 500, path);
    }
  });
});
