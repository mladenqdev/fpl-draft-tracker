/**
 * The real app in a real browser: Chrome opens the real Express app, which
 * gets its data from a made-up FPL (tests/fixtures/browser/league.mjs). So a
 * change in what the server sends shows up here as well. Nothing leaves the
 * machine; a request nobody expected fails the test it happened in.
 *
 * `browserTest(name, async ({ open, world }) => ...)` is one test with its
 * own server and its own FPL. Every `open()` is a new, empty browser profile.
 */
// The server groups gameweeks into months in its own timezone
process.env.TZ = 'UTC';

import { LEAGUE_ID, LINK_STORE, SCOUT_STORE, importServer } from './env.mjs';
import { installClock } from './clock.mjs';
import { GOOD_CODE, createFakeFpl } from './fake-fpl.mjs';
import { launchBrowser, missingForBrowser } from './browser.mjs';
import { BETWEEN_GAMEWEEKS, CURRENT_GW, DURING_GAMEWEEK, HOME, buildFpl } from '../fixtures/browser/league.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import axios, { AxiosError } from 'axios';

assert.equal(HOME.id, LEAGUE_ID, 'the made-up league must be the configured home league');

// Loaded before VERCEL is set, so that they use the files in the test
// directory instead of Supabase. index.js needs VERCEL to not start listening.
await importServer('fpl-link.js');
await importServer('scout-team.js');
const { cache } = await importServer('cache.js');

export const ME = HOME.managers[0].entry_id;
export const [, SECOND, THIRD] = HOME.managers.map((m) => m.entry_id);
const DRAFT = 'https://draft.premierleague.com/api';
const PHOTO_HOST = 'resources.premierleague.com';
// Third parties the page asks for: refused on purpose, the app must not need them
const BLOCKED_HOSTS = ['fonts.googleapis.com', 'fonts.gstatic.com', 'www.googletagmanager.com', 'cdnjs.cloudflare.com'];
const PIXEL = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64'
);

// ============== FPL AND THE SERVER ==============

let instance = 0;

async function startWorld(t, { during = false } = {}) {
  cache.flush();
  fs.rmSync(LINK_STORE, { force: true });
  const now = during ? DURING_GAMEWEEK : BETWEEN_GAMEWEEKS;
  installClock(t, now);

  const { answers, game, scoutRows } = buildFpl({ during });
  fs.writeFileSync(SCOUT_STORE, JSON.stringify({ [LEAGUE_ID]: scoutRows }));
  const picksUrl = (entry, gw = CURRENT_GW) => `${DRAFT}/entry/${entry}/event/${gw}`;
  const fpl = createFakeFpl({ entryId: ME, picks: answers[picksUrl(ME)].picks });

  const world = {
    now,
    fpl,
    game,
    down: new Set(),
    /** path -> { type, body } served instead of the real file, as after a deploy; the page's own stubs do not see what a service worker fetches */
    files: new Map(),
    /** What FPL answers at a Draft API path, to look at or to change. */
    draft: (apiPath) => answers[`${DRAFT}${apiPath}`],
    squadOf: (entry) => answers[picksUrl(entry)].picks.map((pick) => pick.element),
    player: (id) => answers[`${DRAFT}/bootstrap-static`].elements.find((p) => p.id === id),
    freeAgents: (type) => {
      const free = answers[`${DRAFT}/league/${HOME.id}/element-status`].element_status.filter((s) => !s.owner);
      return free.map((s) => world.player(s.element)).filter((p) => p.element_type === type && p.status === 'a');
    }
  };

  const stray = [];
  const previousAdapter = axios.defaults.adapter;
  axios.defaults.adapter = async (config) => {
    const method = (config.method || 'get').toUpperCase();
    const { url } = config;
    let result;
    if (world.down.has(url.replace(DRAFT, ''))) result = { status: 503, data: 'maintenance' };
    else if (method === 'GET' && answers[url]) result = { status: 200, data: answers[url] };
    else result = await fpl.handle({ method, url, headers: config.headers, body: parseBody(config.data) });
    if (!result) {
      stray.push(`${method} ${url}`);
      throw new Error(`Unexpected request in a test: ${method} ${url}`);
    }
    const response = { statusText: '', headers: {}, config, request: {}, ...result };
    if (config.validateStatus && !config.validateStatus(response.status)) {
      throw new AxiosError(`Request failed with status code ${response.status}`, 'ERR_TEST', config, {}, response);
    }
    return response;
  };

  // A new copy each time, rate limits are counted in memory
  process.env.VERCEL = '1';
  const { default: app } = await importServer('index.js', { instance: `browser-${++instance}` });
  delete process.env.VERCEL;
  const server = await new Promise((resolve) => {
    const s = http.createServer((req, res) => {
      const file = world.files.get(req.url.split('?')[0]);
      if (!file) return app(req, res);
      res.writeHead(200, { 'Content-Type': file.type, 'Cache-Control': 'no-cache' }).end(file.body);
    });
    s.listen(0, '127.0.0.1', () => resolve(s));
  });
  world.origin = `http://127.0.0.1:${server.address().port}`;
  world.stopServer = async () => {
    if (!server.listening) return;
    const closed = new Promise((resolve) => server.close(resolve));
    server.closeAllConnections();
    await closed;
  };
  t.after(async () => {
    await world.stopServer();
    // Whatever the server was still computing would end up in the next test's cache
    while (cache.pending.size) await Promise.allSettled([...cache.pending.values()]);
    axios.defaults.adapter = previousAdapter;
    assert.deepEqual(stray, [], 'the server asked FPL for something the made-up FPL does not know');
  });

  /** Logs in the way the app does and returns the key the browser would keep. */
  world.connectFpl = async () => {
    const res = await fetch(`${world.origin}/api/fpl/connect`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        url: `https://draft.premierleague.com/#code=${GOOD_CODE}&state=x`,
        verifier: 'v'.repeat(64),
        league_id: String(HOME.id),
        entry_id: ME
      })
    });
    const body = await res.json();
    assert.equal(res.status, 200, `connecting failed: ${JSON.stringify(body)}`);
    return body.key;
  };
  return world;
}

function parseBody(data) {
  try {
    return JSON.parse(data);
  } catch {
    return data;
  }
}

// ============== THE PAGE ==============

// The page's Date starts at the test's moment and ticks at normal speed.
// (Chrome's virtual time would do as well but stalls on open requests.)
const fixedDate = (now) => `{
  const RealDate = Date;
  const base = RealDate.parse(${JSON.stringify(now)});
  window.Date = class Date extends RealDate {
    constructor(...args) { super(...(args.length ? args : [Date.now()])); }
    static now() { return Math.floor(base + performance.now()); }
  };
}`;

// Only on the first page of a tab: a reload must find what the app saved
const presetStorage = (values) => `
  if (location.protocol.startsWith('http') && !sessionStorage.getItem('test-storage-set')) {
    sessionStorage.setItem('test-storage-set', '1');
    for (const [key, value] of Object.entries(${JSON.stringify(values)})) localStorage.setItem(key, value);
  }`;

let browser = null;
const getBrowser = () => (browser ??= launchBrowser());
after(async () => {
  await (await browser?.catch(() => null))?.close();
});

/**
 * Options besides those of newPage: `hash` and `league` to start with (null:
 * a first visit), `storage`, `connected` for a linked FPL account, `photos`
 * to say whether the photo host has the players' pictures, `stubs` for answers
 * that must be in place before the page asks, `script` to run before the app's.
 */
async function openApp(t, world, options = {}) {
  const { hash = '', league = HOME.id, storage = {}, connected = false, photos = true, stubs: early = {}, script = '', ...pageOptions } = options;
  const stored = { ...storage };
  if (league) stored.fpl_league_id = String(league);
  if (connected) stored[`fpl_link_${ME}`] = await world.connectFpl();

  const requests = [];
  const unexpected = [];
  const stubs = new Map(Object.entries(early));
  const onRequest = async (request) => {
    const url = new URL(request.url);
    if (url.protocol === 'data:' || url.protocol === 'blob:') return null;
    if (url.origin === world.origin) {
      const call = { method: request.method, path: url.pathname + url.search, body: parseBody(request.body) };
      requests.push(call);
      return stubs.get(url.pathname)?.(call) ?? null;
    }
    if (url.host === PHOTO_HOST) {
      return photos ? { type: 'image/png', body: PIXEL } : { status: 404, type: 'text/plain', body: 'no photo' };
    }
    if (!BLOCKED_HOSTS.includes(url.host)) unexpected.push(`${request.method} ${request.url}`);
    return 'block';
  };

  const page = await (await getBrowser()).newPage({
    timezone: 'Europe/Belgrade',
    locale: 'en-GB',
    initScript: fixedDate(world.now) + presetStorage(stored) + script,
    coverage: !!process.env.BROWSER_COVERAGE,
    ...pageOptions,
    onRequest
  });
  Object.assign(page, {
    requests,
    /** Answers one path instead of the server; `answer` may be async, nothing means ask the server. */
    stub: (pathname, answer) => stubs.set(pathname, answer),
    calls: (pathname) => requests.filter((r) => r.path === pathname),
    openedWith: hash,
    storage: (key) => page.evaluate((k) => localStorage.getItem(k), key),
    hash: () => page.evaluate('location.hash'),
    /**
     * What does not fit the screen, empty when all does. Cards clip what is
     * too wide, so the page's own width is not enough to tell. Rows made to
     * scroll sideways are fine.
     */
    overflow: () =>
      page.evaluate((width) => {
        const pageWidth = document.documentElement.scrollWidth;
        const canScroll = (el) => ['auto', 'scroll'].includes(getComputedStyle(el).overflowX);
        const inScroller = (el) => {
          for (let up = el.parentElement; up && up !== document.body; up = up.parentElement) if (canScroll(up)) return true;
          return false;
        };
        const cut = [...document.body.querySelectorAll('*')]
          .filter((el) => el.checkVisibility() && !inScroller(el))
          .map((el) => ({ el, ...el.getBoundingClientRect().toJSON() }))
          .filter((box) => box.width && (box.right > width + 1 || box.left < -1))
          .slice(0, 8)
          .map(({ el, left, right }) => `${el.tagName.toLowerCase()}.${el.getAttribute('class')} from ${Math.round(left)} to ${Math.round(right)}`);
        return [...(pageWidth > width ? [`the page is ${pageWidth} wide`] : []), ...cut];
      }, page.width)
  });
  world.pages.push(page);
  t.after(async () => {
    if (process.env.BROWSER_COVERAGE) {
      const scripts = await page.takeCoverage();
      const file = path.join(process.env.BROWSER_COVERAGE, `${process.pid}-${requests.length}-${performance.now()}.json`);
      fs.writeFileSync(file, JSON.stringify(scripts.filter((s) => s.url.endsWith('/static/app.js'))));
    }
    await page.close();
    assert.deepEqual(unexpected, [], 'the page made requests to unknown hosts');
    assert.deepEqual(page.exceptions, [], 'errors thrown in the page');
    if (!page.expectsConsoleErrors) assert.deepEqual(page.consoleErrors, [], 'errors logged in the page');
  });

  await page.goto(`${world.origin}/${hash}`);
  if (league) await page.see('#leagueInfo');
  else await page.see('#leagueChooser');
  await page.gone('#loadingOverlay');
  return page;
}

// ============== TESTS ==============

const missing = missingForBrowser();
if (missing) process.stderr.write(`\nBROWSER TESTS SKIPPED: ${missing}\n`);

async function saveScreenshots(pages) {
  const dir = path.join(os.tmpdir(), 'fpl-tracker-browser-failures');
  fs.mkdirSync(dir, { recursive: true });
  const files = [];
  for (const page of pages) {
    const file = path.join(dir, `${process.pid}-${Math.round(performance.now())}.png`);
    await page.screenshot(file).then(() => files.push(file), () => {});
  }
  return files;
}

export function browserTest(name, options, fn = options) {
  const { during, ...testOptions } = typeof options === 'function' ? {} : options;
  test(name, { timeout: 60_000, ...testOptions, ...(missing && { skip: missing }) }, async (t) => {
    const world = await startWorld(t, { during });
    world.pages = [];
    try {
      await fn({ world, open: (pageOptions) => openApp(t, world, pageOptions) });
    } catch (error) {
      if (!testOptions.todo) {
        const files = await saveScreenshots(world.pages);
        if (files.length) error.message += `\nScreenshots: ${files.join(', ')}`;
      }
      throw error;
    }
  });
}
