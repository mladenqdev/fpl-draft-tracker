/**
 * Runs the real, unchanged static/app.js in node:vm, against the real
 * templates/index.html held in a small DOM (mini-dom.mjs). Nothing here
 * reaches the network, the disk or the machine's clock.
 *
 *   const world = loadApp(t, { now, hash, fetch: { '/api/x': body } });
 *   const app = world.app({ standingsData });
 *
 * Things worth knowing:
 * - `app()` runs the real constructor with init() left out, so the starting
 *   state is always the one in the source and nothing is loaded or bound.
 *   Call the setup* methods yourself when a test needs the listeners.
 * - `start()` is the page opening: the real init() with everything it wires
 *   and the requests it makes.
 * - Objects made by app.js belong to another realm, so deepEqual against a
 *   literal fails on the prototype. Wrap them in plain().
 * - Time stands still until clock.tick(ms). Promises still settle by
 *   themselves; `await settle()` lets them.
 * - A request no route answers fails the test, even when app.js swallows it.
 * - The script is compiled once per process, which is also what makes the
 *   coverage figures add up.
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import vm from 'node:vm';
import { Document } from './mini-dom.mjs';

// Several formatters print local time
process.env.TZ = 'UTC';

// APP_JS_PATH exists only to run these tests against a deliberately broken copy
const APP_PATH = process.env.APP_JS_PATH ?? fileURLToPath(new URL('../../static/app.js', import.meta.url));
const TEMPLATE = readFileSync(new URL('../../templates/index.html', import.meta.url), 'utf8');
const script = new vm.Script(readFileSync(APP_PATH, 'utf8'), { filename: pathToFileURL(APP_PATH).href });

const CONSTANTS =
  'LEGACY_SEASONS, CASH_BY_RANK, BIG_CASH_BY_RANK, MID_SEASON_GW, LAST_GW, MONTH_CASH_OVERRIDES, RACE_COLORS, RACE_MODES';

/** Copies an app.js object into this realm */
export const plain = (value) => (value === undefined ? undefined : JSON.parse(JSON.stringify(value)));

/** Lets every promise that can settle do so */
export async function settle() {
  for (let i = 0; i < 3; i++) await new Promise((resolve) => setImmediate(resolve));
}

/** Text with whitespace collapsed (Intl also uses narrow no-break spaces) */
export const squash = (text) => text.replace(/\s+/g, ' ').trim();

/** A promise to be answered later, for tests about slow responses */
export function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((yes, no) => ([resolve, reject] = [yes, no]));
  return { promise, resolve, reject };
}

/** What a fetch route can return to control the status */
export const reply = (status, body) => ({ __reply: true, status, body });

function createClock(startIso) {
  let now = Date.parse(startIso);
  let nextId = 1;
  const timers = new Map();
  const add = (handler, delay, repeat) => {
    timers.set(nextId, { handler, at: now + delay, delay, repeat });
    return nextId++;
  };
  return {
    Date: class extends Date {
      constructor(...args) {
        super(...(args.length ? args : [now]));
      }
      static now() {
        return now;
      }
    },
    setTimeout: (handler, delay = 0) => add(handler, delay, false),
    setInterval: (handler, delay = 0) => add(handler, delay, true),
    clear: (id) => timers.delete(id),
    /** [{ delay, repeat }] of everything still scheduled */
    pending: () => [...timers.values()].map(({ delay, repeat }) => ({ delay, repeat })),
    tick(ms) {
      const end = now + ms;
      for (;;) {
        const due = [...timers].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
        if (!due) break;
        const [id, timer] = due;
        now = timer.at;
        if (timer.repeat) timer.at += timer.delay;
        else timers.delete(id);
        timer.handler();
      }
      now = end;
    }
  };
}

// The real digest finishes on another thread, at a moment settle() cannot know
const webCrypto = {
  getRandomValues: (array) => globalThis.crypto.getRandomValues(array),
  subtle: {
    digest: async (algorithm, data) => {
      assert.equal(algorithm, 'SHA-256');
      return Uint8Array.from(createHash('sha256').update(data).digest()).buffer;
    }
  }
};

function createStorage(initial) {
  const items = new Map(Object.entries(initial).map(([k, v]) => [k, String(v)]));
  return {
    getItem: (key) => items.get(key) ?? null,
    setItem: (key, value) => void items.set(key, String(value)),
    removeItem: (key) => void items.delete(key),
    all: () => Object.fromEntries(items)
  };
}

/**
 * `routes` maps a path to a body, a reply(), or a function (request) => either
 * of them (or a promise). A key ending in * matches by prefix. It may also be
 * one function for everything, returning undefined for "not mine".
 */
function createFetch(routes, unexpected) {
  const requests = [];
  const find = (url) => {
    if (typeof routes === 'function') return routes;
    if (url in routes) return routes[url];
    const key = Object.keys(routes).find((k) => k.endsWith('*') && url.startsWith(k.slice(0, -1)));
    return key && routes[key];
  };
  const fetch = async (url, options = {}) => {
    const request = {
      url,
      method: options?.method ?? 'GET',
      body: options?.body ? JSON.parse(options.body) : undefined
    };
    requests.push(request);
    const route = find(url);
    const answer = typeof route === 'function' ? await route(request) : route;
    if (answer === undefined) {
      unexpected.push(`${request.method} ${url}`);
      throw new Error(`Unexpected request: ${url}`);
    }
    const { status, body } = answer?.__reply ? answer : { status: 200, body: answer };
    return {
      ok: status >= 200 && status < 300,
      status,
      json: async () => {
        // A string body stands for a page that is not JSON
        if (typeof body === 'string') return JSON.parse(body);
        return structuredClone(body);
      }
    };
  };
  return { fetch, requests };
}

export function loadApp(
  t,
  { now = '2026-12-28T10:00:00Z', hash = '', storage = {}, fetch: routes = {}, navigator = {}, globals = {} } = {}
) {
  const clock = createClock(now);
  const localStorage = createStorage(storage);
  const document = new Document(TEMPLATE);
  const unexpected = [];
  const { fetch, requests } = createFetch(routes, unexpected);
  const logs = [];
  const log = (level) => (...args) => {
    logs.push([level, ...args]);
    if (process.env.TEST_LOGS) console[level](...args);
  };
  const urls = [];
  const go = (method) => (_state, _title, url) => {
    urls.push([method, url]);
    sandbox.location.hash = url;
  };
  const windowListeners = [];
  const resizeObservers = [];

  const sandbox = {
    document,
    localStorage,
    fetch,
    console: { error: log('error'), info: log('info'), log: log('log'), warn: log('warn') },
    location: { hash },
    history: { pushState: go('push'), replaceState: go('replace') },
    navigator: { userAgent: 'test', ...navigator },
    Date: clock.Date,
    setTimeout: clock.setTimeout,
    setInterval: clock.setInterval,
    clearTimeout: clock.clear,
    clearInterval: clock.clear,
    addEventListener: (type, handler) => windowListeners.push({ type, handler }),
    scrollY: 0,
    scrollTo: (...args) => sandbox.scrolls.push(args),
    scrolls: [],
    innerWidth: 412,
    ResizeObserver: class {
      constructor(callback) {
        this.callback = callback;
        this.connected = false;
        resizeObservers.push(this);
      }
      observe() {
        this.connected = true;
      }
      disconnect() {
        this.connected = false;
      }
    },
    AbortController,
    URL,
    URLSearchParams,
    TextEncoder,
    crypto: webCrypto,
    btoa,
    atob,
    ...globals
  };
  sandbox.window = sandbox;

  const context = vm.createContext(sandbox);
  script.runInContext(context);
  const classes = vm.runInContext(
    `({ FPLDraftApp, RaceChart, ${CONSTANTS}, AppWithoutInit: class extends FPLDraftApp { init() {} } })`,
    context
  );

  // The element fields init() fills in, read from its source so that they
  // cannot drift apart
  const elementFields = [
    ...classes.FPLDraftApp.prototype.init
      .toString()
      .matchAll(/this\.(\w+) = document\.getElementById\("(\w+)"\)/g)
  ].map(([, field, id]) => [field, id]);

  t.after(() => assert.deepEqual(unexpected, [], 'requests that no route answered'));

  return {
    ...classes,
    clock,
    localStorage,
    document,
    window: sandbox,
    requests,
    logs,
    urls,
    resizeObservers,
    elementFields,
    $: (selector) => document.querySelector(selector),
    $$: (selector) => document.querySelectorAll(selector),
    fireWindow: (type) => windowListeners.filter((l) => l.type === type).forEach((l) => l.handler({ type })),
    app(fields = {}) {
      const app = new classes.AppWithoutInit();
      for (const [field, id] of elementFields) app[field] = document.getElementById(id);
      // Inline handlers in the markup call window.app
      sandbox.app = app;
      return Object.assign(app, fields);
    },
    start() {
      document.run({ type: 'DOMContentLoaded' });
      return sandbox.app;
    },
    /** Replaces methods with recorders; returns the list of [name, ...args] */
    spy(app, ...names) {
      const calls = [];
      for (const name of names) app[name] = (...args) => void calls.push([name, ...args]);
      return calls;
    }
  };
}
