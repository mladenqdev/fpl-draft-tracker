import { importServer } from './helpers/env.mjs';
import { installClock } from './helpers/clock.mjs';
import assert from 'node:assert/strict';
import { beforeEach, describe, test } from 'node:test';

const { cache } = await importServer('cache.js');

beforeEach(() => {
  cache.flush();
  cache.stats = { hits: 0, misses: 0, sets: 0 };
});

/** A source that counts its calls and can be told to fail. */
function source(...values) {
  const load = async () => {
    load.calls += 1;
    if (load.failing) throw new Error('upstream down');
    return values[Math.min(load.calls, values.length) - 1];
  };
  load.calls = 0;
  return load;
}

describe('cached calls', () => {
  test('the first call loads, the next ones share the same object', async () => {
    const load = source({ a: 1 });
    const first = await cache.wrap('k', load, 60);
    assert.equal(await cache.wrap('k', load, 60), first);
    assert.equal(load.calls, 1);
  });

  test('load again once the time is up', async (t) => {
    const clock = installClock(t, '2026-10-01T12:00:00Z');
    const load = source('old', 'new');
    await cache.wrap('k', load, 60);
    clock.advance({ seconds: 58 });
    assert.equal(await cache.wrap('k', load, 60), 'old');
    clock.advance({ seconds: 4 });
    assert.equal(await cache.wrap('k', load, 60), 'new');
  });

  test('empty answers are answers too', async () => {
    for (const value of [null, 0, '', false]) {
      cache.flush();
      const load = source(value);
      await cache.wrap('k', load, 60);
      assert.equal(await cache.wrap('k', load, 60), value);
      assert.equal(load.calls, 1, String(value));
    }
  });

  test('keys do not mix', async () => {
    await cache.wrap('a', source('A'), 60);
    assert.equal(await cache.wrap('b', source('B'), 60), 'B');
  });

  test('calls made while the first is loading wait for it', async () => {
    const loading = [];
    const load = () => new Promise((resolve) => loading.push(resolve));
    const waiting = [cache.wrap('k', load, 60), cache.wrap('k', load, 60), cache.wrap('k', load, 60)];
    for (const finish of loading) finish('value');
    assert.deepEqual(await Promise.all(waiting), ['value', 'value', 'value']);
    assert.equal(loading.length, 1);
  });
});

test('a result can be handed out without being kept', async () => {
  const load = source('part', 'whole');
  const read = () => cache.wrap('k', load, 60, { cacheIf: (value) => value === 'whole', staleTtl: 3600 });
  assert.equal(await read(), 'part');
  assert.equal(cache.get('stale:k'), undefined);
  assert.equal(await read(), 'whole');
  await read();
  assert.equal(load.calls, 2);
});

describe('when loading fails', () => {
  test('everybody waiting gets the error, and the next call tries again', async () => {
    const load = source('value', 'value');
    load.failing = true;
    const results = await Promise.allSettled([cache.wrap('k', load, 60), cache.wrap('k', load, 60)]);
    assert.deepEqual(results.map((r) => r.reason?.message), ['upstream down', 'upstream down']);
    assert.equal(load.calls, 1);
    load.failing = false;
    assert.equal(await cache.wrap('k', load, 60), 'value');
  });

  test('the last good copy is served for as long as it is kept', async (t) => {
    const clock = installClock(t, '2026-10-01T12:00:00Z');
    const load = source('good');
    const read = () => cache.wrap('k', load, 30, { staleTtl: 3600 });
    await read();
    load.failing = true;
    clock.advance({ minutes: 59 });
    assert.equal(await read(), 'good');
    assert.equal(load.calls, 2, 'the source is asked before the copy is used');
    clock.advance({ minutes: 2 });
    await assert.rejects(read(), /upstream down/);
  });

  test('the copy is replaced as soon as loading works again', async (t) => {
    const clock = installClock(t, '2026-10-01T12:00:00Z');
    const load = source('first', 'unused', 'third');
    const read = () => cache.wrap('k', load, 30, { staleTtl: 3600 });
    await read();
    clock.advance({ minutes: 1 });
    load.failing = true;
    await read();
    load.failing = false;
    assert.equal(await read(), 'third');
  });

  test('without being asked to keep one there is no old copy', async (t) => {
    const clock = installClock(t, '2026-10-01T12:00:00Z');
    const load = source('good');
    await cache.wrap('k', load, 30);
    clock.advance({ minutes: 1 });
    load.failing = true;
    await assert.rejects(cache.wrap('k', load, 30), /upstream down/);
  });
});

test('del forgets one key, flush all of them', async () => {
  cache.set('a', 1, 60);
  cache.set('b', 2, 60);
  assert.equal(cache.del('a'), 1);
  assert.equal(cache.del('a'), 0);
  assert.deepEqual([cache.get('a'), cache.get('b')], [undefined, 2]);
  cache.flush();
  assert.equal(cache.get('b'), undefined);
});

test('statistics count hits, misses and stores', async () => {
  assert.deepEqual(cache.getStats(), { hits: 0, misses: 0, sets: 0, hitRate: '0%', keys: 0, keyList: [] });
  const load = source('v');
  for (let i = 0; i < 3; i++) await cache.wrap('k', load, 60);
  assert.deepEqual(cache.getStats(), { hits: 2, misses: 1, sets: 1, hitRate: '66.67%', keys: 1, keyList: ['k'] });
});
