// static/sw.js, the real file, run with a fake worker scope.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const file = path.join(root, 'static', 'sw.js');
const source = fs.readFileSync(file, 'utf8');
const ORIGIN = 'https://tracker.test';
const skip = typeof Response === 'undefined' && `needs Response, this is Node ${process.version}`;

const settle = () => new Promise((resolve) => setImmediate(resolve));
const keyOf = (request) => new URL(typeof request === 'string' ? request : request.url, ORIGIN).href;

function startWorker({ fetch = async () => new Response('from network') } = {}) {
  const handlers = {};
  const stores = new Map();
  const worker = { stores, fetched: [], notifications: [], opened: [], windows: [], claimed: false, skippedWaiting: false };

  const open = async (name) => {
    if (!stores.has(name)) stores.set(name, new Map());
    const entries = stores.get(name);
    const put = async (request, response) => void entries.set(keyOf(request), response);
    return {
      put,
      addAll: async (urls) => {
        for (const url of urls) await put(url, new Response(`precached ${url}`));
      }
    };
  };
  const context = vm.createContext({
    URL,
    console: { log() {}, error() {} },
    fetch: async (request) => {
      worker.fetched.push(keyOf(request));
      return fetch(request);
    },
    caches: {
      open,
      keys: async () => [...stores.keys()],
      delete: async (name) => stores.delete(name),
      match: async (request) => {
        for (const entries of stores.values()) {
          const hit = entries.get(keyOf(request));
          if (hit) return hit.clone();
        }
        return undefined;
      }
    },
    self: {
      addEventListener: (type, handler) => (handlers[type] = handler),
      skipWaiting: () => (worker.skippedWaiting = true),
      registration: { showNotification: async (title, options) => void worker.notifications.push({ title, ...options }) },
      clients: {
        claim: () => (worker.claimed = true),
        matchAll: async () => worker.windows,
        openWindow: async (url) => void worker.opened.push(url)
      }
    }
  });
  vm.runInContext(source, context, { filename: file });

  worker.cacheName = vm.runInContext('CACHE_NAME', context);
  worker.precacheList = [...vm.runInContext('STATIC_ASSETS', context)];
  worker.openCache = open;
  worker.fire = async (type, event = {}) => {
    let promise;
    handlers[type]({ waitUntil: (p) => (promise = p), respondWith: (p) => (promise = p), ...event });
    return promise;
  };
  /** What the page gets, or undefined when the worker leaves the request to the browser. */
  worker.request = async (url) => {
    const response = await worker.fire('fetch', { request: { url: new URL(url, ORIGIN).href } });
    await settle();
    return response;
  };
  worker.cachedText = (url) => stores.get(worker.cacheName)?.get(keyOf(url))?.clone().text();
  return worker;
}

const offline = async () => {
  throw new TypeError('Failed to fetch');
};

describe('service worker', { skip }, () => {
  test('the cache name is fpl-draft-v<number>', () => {
    assert.match(startWorker().cacheName, /^fpl-draft-v\d+$/);
  });

  test('install caches the page, the script and the stylesheet, and does not wait', async () => {
    const worker = startWorker();
    await worker.fire('install');
    assert.equal(worker.skippedWaiting, true);
    const cached = [...worker.stores.get(worker.cacheName).keys()].map((url) => new URL(url).pathname);
    for (const needed of ['/', '/static/app.js', '/static/styles.css']) {
      assert.ok(cached.includes(needed), `${needed} is not precached`);
    }
  });

  test('every precached file exists (one missing file would make install fail)', () => {
    for (const url of startWorker().precacheList) {
      const onDisk = url === '/' ? 'templates/index.html' : url.slice(1);
      assert.ok(fs.existsSync(path.join(root, onDisk)), `${url} does not exist`);
    }
  });

  test('everything the page itself loads from /static is precached', () => {
    const { precacheList } = startWorker();
    const html = fs.readFileSync(path.join(root, 'templates/index.html'), 'utf8');
    const needed = [...html.matchAll(/<(?:script|link)[^>]*(?:src|href)="(\/static\/[^"]+\.(?:js|css|json))"/g)].map((m) => m[1]);
    assert.ok(needed.length >= 3);
    for (const url of needed) assert.ok(precacheList.includes(url), `${url} is not precached`);
  });

  test('activate deletes old caches, keeps the current one and takes over open pages', async () => {
    const worker = startWorker();
    await worker.openCache('fpl-draft-v1');
    await worker.openCache('something-else');
    await worker.fire('install');
    await worker.fire('activate');
    assert.deepEqual([...worker.stores.keys()], [worker.cacheName]);
    assert.equal(worker.claimed, true);
  });

  test('API answers come from the network and are never stored', async () => {
    const worker = startWorker({ fetch: async () => new Response('live') });
    await worker.fire('install');
    assert.equal(await (await worker.request('/api/config')).text(), 'live');
    assert.equal(worker.cachedText('/api/config'), undefined);
  });

  test('without a network an API request falls back to a stored copy, if there is one', async () => {
    const worker = startWorker({ fetch: offline });
    const cache = await worker.openCache(worker.cacheName);
    await cache.put('/api/config', new Response('stored'));
    assert.equal(await (await worker.request('/api/config')).text(), 'stored');
    assert.equal(await worker.request('/api/gameweek/current'), undefined);
  });

  test('a stored file is served at once and refreshed for the next time', async () => {
    const worker = startWorker({ fetch: async () => new Response('new version') });
    await worker.fire('install');
    assert.equal(await (await worker.request('/static/app.js')).text(), 'precached /static/app.js');
    assert.equal(await worker.cachedText('/static/app.js'), 'new version');
  });

  test('a failed refresh keeps the stored file', async () => {
    for (const fetch of [offline, async () => new Response('broken', { status: 500 })]) {
      const worker = startWorker({ fetch });
      await worker.fire('install');
      assert.equal(await (await worker.request('/static/app.js')).text(), 'precached /static/app.js');
      assert.equal(await worker.cachedText('/static/app.js'), 'precached /static/app.js');
    }
  });

  test('a file seen for the first time is fetched and stored', async () => {
    const worker = startWorker({ fetch: async () => new Response('badge') });
    assert.equal(await (await worker.request('/static/badges/ARS.svg')).text(), 'badge');
    assert.equal(await worker.cachedText('/static/badges/ARS.svg'), 'badge');
  });

  test('an error page is passed on but not stored', async () => {
    const worker = startWorker({ fetch: async () => new Response('gone', { status: 404 }) });
    assert.equal((await worker.request('/static/badges/XXX.svg')).status, 404);
    assert.equal(worker.cachedText('/static/badges/XXX.svg'), undefined);
  });

  test('player photos are left to the browser', async () => {
    const worker = startWorker();
    assert.equal(await worker.request('https://resources.premierleague.com/photos/1.png'), undefined);
    assert.deepEqual(worker.fetched, []);
  });
});

describe('push notifications in the service worker', { skip }, () => {
  test('shows what the server sent', async () => {
    const worker = startWorker();
    const payload = { title: '⚽ Goal!', body: 'Fenley (ARS) scored vs CHE', tag: '3001:5:goal:1:1', data: { url: '/#live' } };
    await worker.fire('push', { data: { json: () => payload } });
    const [shown] = worker.notifications;
    assert.equal(shown.title, payload.title);
    assert.equal(shown.body, payload.body);
    assert.equal(shown.tag, payload.tag);
    assert.equal(shown.renotify, true);
    assert.equal(shown.data.url, '/#live');
  });

  test('its icons exist', async () => {
    const worker = startWorker();
    await worker.fire('push', {});
    for (const icon of [worker.notifications[0].icon, worker.notifications[0].badge]) {
      assert.ok(fs.existsSync(path.join(root, icon.slice(1))), `${icon} does not exist`);
    }
  });

  test('a broken or empty message still shows a notification (browsers require one)', async () => {
    const broken = { json: () => JSON.parse('not json') };
    for (const event of [{ data: broken }, {}]) {
      const worker = startWorker();
      await worker.fire('push', event);
      assert.equal(worker.notifications.length, 1);
      assert.equal(worker.notifications[0].title, 'FPL Draft Tracker');
      // renotify without a tag makes showNotification throw
      assert.equal(worker.notifications[0].renotify, false);
    }
  });

  const tapped = (data) => {
    const notification = { data, closed: false, close: () => (notification.closed = true) };
    return notification;
  };

  test('a tap brings the open app to the front and tells it to show Live', async () => {
    const worker = startWorker();
    const messages = [];
    const appWindow = { focused: false, focus: async () => void (appWindow.focused = true), postMessage: (m) => messages.push({ ...m }) };
    worker.windows.push(appWindow);
    const notification = tapped({ url: '/#live' });
    await worker.fire('notificationclick', { notification });
    assert.equal(notification.closed, true);
    assert.equal(appWindow.focused, true);
    assert.deepEqual(messages, [{ type: 'open-live' }]);
    assert.deepEqual(worker.opened, []);
  });

  test('a tap with the app closed opens it on the address in the message, or on Live', async () => {
    const worker = startWorker();
    await worker.fire('notificationclick', { notification: tapped({ url: '/#live/pick' }) });
    await worker.fire('notificationclick', { notification: tapped(undefined) });
    assert.deepEqual(worker.opened, ['/#live/pick', '/#live']);
  });
});
