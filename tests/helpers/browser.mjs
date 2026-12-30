/**
 * Drives the locally installed Chrome over the DevTools Protocol with Node
 * built-ins only. Knows nothing about this app; see browser-app.mjs for that.
 */
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const USUAL_PATHS = {
  darwin: [
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    path.join(os.homedir(), 'Applications/Google Chrome.app/Contents/MacOS/Google Chrome'),
    '/Applications/Chromium.app/Contents/MacOS/Chromium'
  ],
  linux: [
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/opt/google/chrome/chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/snap/bin/chromium'
  ],
  win32: ['PROGRAMFILES', 'PROGRAMFILES(X86)', 'LOCALAPPDATA']
    .map((name) => process.env[name])
    .filter(Boolean)
    .map((dir) => path.join(dir, 'Google/Chrome/Application/chrome.exe'))
};

/** CHROME_PATH, when set, is the only place looked at. */
export function chromePath() {
  const candidates = process.env.CHROME_PATH ? [process.env.CHROME_PATH] : USUAL_PATHS[process.platform] ?? [];
  return candidates.find((file) => fs.existsSync(file)) ?? null;
}

/** Why browser tests cannot run here, or null when they can. */
export function missingForBrowser() {
  if (typeof WebSocket !== 'function') return `needs Node 22 or newer (global WebSocket), this is ${process.version}`;
  if (!chromePath()) {
    return process.env.CHROME_PATH
      ? `no Chrome at CHROME_PATH (${process.env.CHROME_PATH})`
      : 'Chrome was not found, install it or set CHROME_PATH';
  }
  return null;
}

export const hasChrome = () => !missingForBrowser();

const START_TIMEOUT_MS = 20_000;
const WAIT_TIMEOUT_MS = 8_000;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const FLAGS = [
  '--headless=new',
  '--remote-debugging-port=0',
  '--no-first-run',
  '--no-default-browser-check',
  '--disable-background-networking',
  '--disable-component-update',
  // Every start would otherwise wake Google's updater, which then lingers
  '--disable-updater-scheduler',
  '--disable-sync',
  '--disable-extensions',
  '--disable-crash-reporter',
  '--disable-background-timer-throttling',
  '--disable-backgrounding-occluded-windows',
  '--disable-renderer-backgrounding',
  '--mute-audio',
  '--use-mock-keychain',
  '--password-store=basic',
  // Also stops what request interception cannot see (service workers, Chrome
  // itself): no name resolves, only the local test server can be reached
  '--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1'
];

// ============== PROCESS ==============

function killTree(proc) {
  if (!proc) return;
  try {
    if (process.platform === 'win32') spawn('taskkill', ['/pid', String(proc.pid), '/T', '/F'], { stdio: 'ignore' });
    else process.kill(-proc.pid, 'SIGKILL');
  } catch {
    // Already gone
  }
}

/**
 * Chrome's crash handler leaves the process group and now and then stays
 * behind. It keeps the working directory, which no other process has.
 */
function killCrashHandler(dataDir) {
  let pids = [];
  try {
    if (process.platform === 'darwin') {
      pids = execFileSync('lsof', ['-a', '-c', 'chrome', '-d', 'cwd', '-t', '--', dataDir], { stdio: ['ignore', 'pipe', 'ignore'] })
        .toString()
        .split('\n')
        .filter(Boolean);
    } else if (process.platform === 'linux') {
      pids = fs.readdirSync('/proc').filter((pid) => {
        try {
          return fs.readlinkSync(`/proc/${pid}/cwd`) === dataDir;
        } catch {
          return false;
        }
      });
    }
  } catch {
    // lsof exits with 1 when there is nothing to list
  }
  for (const pid of pids) {
    try {
      process.kill(Number(pid), 'SIGKILL');
    } catch {
      // Ended by itself meanwhile
    }
  }
}

/**
 * Outlives this process on purpose: its stdin closes when we end in any way,
 * SIGKILL included, and it then cleans up what we no longer can.
 */
function startWatchdog(proc, dataDir) {
  if (process.platform === 'win32') return null;
  const script = `cat >/dev/null
    kill -9 -- "-$1" 2>/dev/null
    sleep 0.5
    for pid in $(lsof -a -c chrome -d cwd -t -- "$2" 2>/dev/null); do kill -9 "$pid"; done
    rm -rf -- "$2"`;
  const dog = spawn('/bin/sh', ['-c', script, 'chrome-watchdog', String(proc.pid), dataDir], {
    detached: true,
    stdio: ['pipe', 'ignore', 'ignore']
  });
  dog.unref();
  dog.stdin.unref();
  return dog;
}

const running = new Set();
function cleanUpAll() {
  for (const cleanUp of running) cleanUp();
}
process.on('exit', cleanUpAll);
for (const [signal, code] of [['SIGINT', 130], ['SIGTERM', 143], ['SIGHUP', 129]]) {
  process.on(signal, () => {
    cleanUpAll();
    process.exit(code);
  });
}

async function startChrome() {
  const dataDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fpl-tracker-chrome-')));
  const flags = process.platform === 'linux' && process.getuid() === 0 ? [...FLAGS, '--no-sandbox'] : FLAGS;
  const proc = spawn(chromePath(), [...flags, `--user-data-dir=${dataDir}`, 'about:blank'], {
    cwd: dataDir,
    // Its own process group, so the whole tree can be killed at once
    detached: process.platform !== 'win32',
    stdio: ['ignore', 'ignore', 'pipe']
  });
  const exited = new Promise((resolve) => proc.once('exit', resolve));
  const watchdog = startWatchdog(proc, dataDir);
  const cleanUp = () => {
    running.delete(cleanUp);
    killTree(proc);
    killCrashHandler(dataDir);
    fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    killTree(watchdog);
  };
  running.add(cleanUp);

  try {
    const wsUrl = await new Promise((resolve, reject) => {
      let output = '';
      const timer = setTimeout(() => reject(new Error(`Chrome did not start:\n${output}`)), START_TIMEOUT_MS);
      const settle = (fn, value) => {
        clearTimeout(timer);
        fn(value);
      };
      proc.once('error', (error) => settle(reject, error));
      proc.once('exit', (code) => settle(reject, new Error(`Chrome exited with ${code}:\n${output}`)));
      proc.stderr.on('data', (chunk) => {
        output += chunk;
        const url = output.match(/DevTools listening on (ws:\S+)/)?.[1];
        if (url) settle(resolve, url);
      });
    });
    // A crash handler that stays behind would hold this pipe, and with it us
    proc.stderr.unref();
    return { proc, wsUrl, dataDir, exited, cleanUp };
  } catch (error) {
    cleanUp();
    throw error;
  }
}

// ============== PROTOCOL ==============

async function connect(wsUrl) {
  const ws = new WebSocket(wsUrl);
  await new Promise((resolve, reject) => {
    ws.onopen = resolve;
    ws.onerror = () => reject(new Error(`Could not connect to Chrome at ${wsUrl}`));
  });
  let lastId = 0;
  const pending = new Map();
  const listeners = new Set();
  ws.onmessage = ({ data }) => {
    const message = JSON.parse(data);
    if (!message.id) {
      for (const listener of [...listeners]) listener(message);
      return;
    }
    const { resolve, reject, method } = pending.get(message.id);
    pending.delete(message.id);
    if (message.error) reject(new Error(`${method}: ${message.error.message}`));
    else resolve(message.result);
  };
  ws.onclose = () => {
    for (const { reject, method } of pending.values()) reject(new Error(`${method}: Chrome went away`));
    pending.clear();
  };
  return {
    listeners,
    close: () => ws.close(),
    send: (method, params = {}, sessionId) =>
      new Promise((resolve, reject) => {
        if (ws.readyState !== WebSocket.OPEN) {
          reject(new Error(`${method}: Chrome went away`));
          return;
        }
        pending.set(++lastId, { resolve, reject, method });
        ws.send(JSON.stringify({ id: lastId, method, params, sessionId }));
      })
  };
}

// ============== PAGE ==============

const errorText = ({ exception, text }) => exception?.description ?? exception?.value ?? text;

/**
 * An isolated page: own storage, cache and service workers.
 *
 * `onRequest({ method, url, body })` decides about every request: return
 * nothing to let it through, 'block', or `{ status, type, body | json }`.
 */
async function openPage(cdp, options) {
  const {
    width = 412,
    height = 915,
    deviceScaleFactor = 2,
    mobile = true,
    timezone,
    locale,
    userAgent,
    initScript,
    serviceWorker = false,
    coverage = false,
    notifications,
    onRequest
  } = options;

  const { browserContextId } = await cdp.send('Target.createBrowserContext');
  if (notifications) {
    // Answers the permission prompt in advance: 'granted' or 'denied'
    await cdp.send('Browser.setPermission', { permission: { name: 'notifications' }, setting: notifications, browserContextId });
  }
  const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank', browserContextId });
  const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
  const send = (method, params) => cdp.send(method, params, sessionId);
  const page = { width, send, exceptions: [], consoleErrors: [] };

  async function answer({ requestId, request }) {
    const verdict = await onRequest({ method: request.method, url: request.url, body: request.postData });
    if (!verdict) return send('Fetch.continueRequest', { requestId });
    if (verdict === 'block') return send('Fetch.failRequest', { requestId, errorReason: 'BlockedByClient' });
    const { status = 200, type = 'application/json', body = JSON.stringify(verdict.json) } = verdict;
    return send('Fetch.fulfillRequest', {
      requestId,
      responseCode: status,
      responseHeaders: [
        { name: 'Content-Type', value: type },
        { name: 'Access-Control-Allow-Origin', value: '*' }
      ],
      body: Buffer.from(body).toString('base64')
    });
  }

  const listener = (message) => {
    if (message.sessionId !== sessionId) return;
    const { method, params } = message;
    if (method === 'Runtime.exceptionThrown') page.exceptions.push(errorText(params.exceptionDetails));
    if (method === 'Runtime.consoleAPICalled' && params.type === 'error') {
      page.consoleErrors.push(params.args.map((arg) => arg.value ?? arg.description).join(' '));
    }
    if (method === 'Page.frameNavigated' && !params.frame.parentId) page.onNavigated?.(params.frame.url);
    // A page that navigates away or closes drops its open requests
    if (method === 'Fetch.requestPaused') answer(params).catch(() => {});
  };
  cdp.listeners.add(listener);

  await Promise.all([
    send('Page.enable'),
    send('Runtime.enable'),
    send('Network.enable'),
    send('Emulation.setFocusEmulationEnabled', { enabled: true }),
    send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor, mobile }),
    send('Emulation.setTouchEmulationEnabled', { enabled: mobile }),
    timezone && send('Emulation.setTimezoneOverride', { timezoneId: timezone }),
    locale && send('Emulation.setLocaleOverride', { locale }),
    userAgent && send('Emulation.setUserAgentOverride', { userAgent }),
    initScript && send('Page.addScriptToEvaluateOnNewDocument', { source: initScript }),
    onRequest && send('Fetch.enable', { patterns: [{ urlPattern: '*' }] })
  ]);
  if (!serviceWorker) {
    // The bypass alone would still let a worker install and take control
    await send('Network.setBypassServiceWorker', { bypass: true });
    await send('Page.addScriptToEvaluateOnNewDocument', {
      source: 'if (navigator.serviceWorker) navigator.serviceWorker.register = () => new Promise(() => {});'
    });
  }
  if (coverage) {
    await send('Profiler.enable');
    await send('Profiler.startPreciseCoverage', { callCount: false, detailed: true });
  }

  /** Runs a function (with JSON arguments) or an expression in the page. */
  page.evaluate = async (code, ...args) => {
    const expression = typeof code === 'function' ? `(${code})(...${JSON.stringify(args)})` : code;
    const result = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (result.exceptionDetails) throw new Error(`In the page: ${errorText(result.exceptionDetails)}`);
    return result.result.value;
  };

  /** Polls until the function or expression gives something truthy, and returns that. */
  page.waitFor = async (code, ...args) => {
    const end = performance.now() + WAIT_TIMEOUT_MS;
    let last;
    for (;;) {
      try {
        last = await page.evaluate(code, ...args);
        if (last) return last;
      } catch (error) {
        // Mid-navigation there is briefly no page to ask
        last = error.message;
      }
      if (performance.now() > end) {
        const what = `${code}${args.length ? ` with ${JSON.stringify(args)}` : ''}`;
        const state = await page
          .evaluate('location.href + "\\n" + document.body.innerText.replace(/\\s+/g, " ").slice(0, 600)')
          .catch((error) => error.message);
        const errors = [...page.exceptions, ...page.consoleErrors].join('\n');
        throw new Error(
          `Waited ${WAIT_TIMEOUT_MS} ms for: ${what}\nLast answer: ${JSON.stringify(last)}\nPage: ${state}${errors && `\nErrors: ${errors}`}`
        );
      }
      await sleep(20);
    }
  };

  /** Waits for a visible element, optionally one that contains a text. */
  page.see = (selector, text = '') =>
    page.waitFor(
      (sel, wanted) =>
        [...document.querySelectorAll(sel)].some((el) => el.checkVisibility() && el.textContent.includes(wanted)),
      selector,
      text
    );
  page.gone = (selector) =>
    page.waitFor((sel) => ![...document.querySelectorAll(sel)].some((el) => el.checkVisibility()), selector);
  page.isVisible = (selector) =>
    page.evaluate((sel) => [...document.querySelectorAll(sel)].some((el) => el.checkVisibility()), selector);
  page.count = (selector) => page.evaluate((sel) => document.querySelectorAll(sel).length, selector);
  /** Text of every match, whitespace collapsed. */
  page.texts = (selector) =>
    page.evaluate(
      (sel) => [...document.querySelectorAll(sel)].map((el) => el.textContent.replace(/\s+/g, ' ').trim()),
      selector
    );

  page.goto = async (url) => {
    const { errorText: failed } = await send('Page.navigate', { url });
    if (failed) throw new Error(`Could not open ${url}: ${failed}`);
  };

  // Where a finger would land: in the middle of the element, once it stopped
  // moving, and only if nothing else lies on top of it
  const aim = (selector, text) =>
    page.waitFor(
      async (sel, wanted) => {
        const el = [...document.querySelectorAll(sel)].find(
          (candidate) => candidate.checkVisibility() && candidate.textContent.includes(wanted)
        );
        if (!el) return null;
        const inView = (r) => r.top >= 0 && r.bottom <= innerHeight && r.left >= 0 && r.right <= innerWidth;
        if (!inView(el.getBoundingClientRect())) {
          el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
        }
        const nextFrame = () => new Promise((resolve) => requestAnimationFrame(resolve));
        await nextFrame();
        const before = el.getBoundingClientRect();
        await nextFrame();
        const { left, top, width: w, height: h } = el.getBoundingClientRect();
        if (before.left !== left || before.top !== top || !w || !h) return null;
        const point = { x: left + w / 2, y: top + h / 2 };
        const hit = document.elementFromPoint(point.x, point.y);
        return hit && (el.contains(hit) || hit.contains(el)) ? point : null;
      },
      selector,
      text
    );

  page.tapAt = async (x, y) => {
    if (mobile) {
      await send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
      await send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      return;
    }
    const button = { x, y, button: 'left', clickCount: 1 };
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', ...button });
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...button });
  };
  /** Taps (clicks on a desktop page) the first visible match, optionally one that contains a text. */
  page.tap = async (selector, text = '') => {
    const { x, y } = await aim(selector, text);
    await page.tapAt(x, y);
  };

  /**
   * Keeps a finger on the first visible match for `ms`, then lifts it. Mobile
   * pages only. A synthesized gesture, because Chrome then also does what it
   * does on a phone when a finger stays down (its own long press and menu);
   * plain touch events leave that out.
   */
  page.hold = async (selector, text = '', ms = 700) => {
    const { x, y } = await aim(selector, text);
    await send('Input.synthesizeTapGesture', { x, y, duration: ms, gestureSourceType: 'touch' });
  };
  /** Clicks the first visible match with the right mouse button. Desktop pages only. */
  page.rightClick = async (selector, text = '') => {
    const { x, y } = await aim(selector, text);
    const button = { x, y, button: 'right', clickCount: 1 };
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', ...button });
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...button });
  };

  page.type = async (selector, text) => {
    await page.tap(selector);
    await page.waitFor((sel) => document.activeElement === document.querySelector(sel), selector);
    await send('Input.insertText', { text });
  };
  page.press = async (key, { shift = false } = {}) => {
    const { code, text } = {
      Enter: { code: 13, text: '\r' },
      Escape: { code: 27 },
      Tab: { code: 9 },
      ' ': { code: 32, text: ' ' }
    }[key];
    const event = { key, windowsVirtualKeyCode: code, modifiers: shift ? 8 : 0 };
    await send('Input.dispatchKeyEvent', { type: text ? 'keyDown' : 'rawKeyDown', text, ...event });
    await send('Input.dispatchKeyEvent', { type: 'keyUp', ...event });
  };
  page.choose = (selector, value) =>
    page.evaluate(
      (sel, wanted) => {
        const select = document.querySelector(sel);
        select.value = wanted;
        select.dispatchEvent(new Event('input', { bubbles: true }));
        select.dispatchEvent(new Event('change', { bubbles: true }));
      },
      selector,
      value
    );

  const goInHistory = async (step) => {
    const { currentIndex, entries } = await send('Page.getNavigationHistory');
    const entry = entries[currentIndex + step];
    if (!entry) throw new Error('There is no such page in the history');
    await send('Page.navigateToHistoryEntry', { entryId: entry.id });
  };
  page.back = () => goInHistory(-1);
  page.forward = () => goInHistory(1);

  page.screenshot = async (file) => {
    const { data } = await send('Page.captureScreenshot');
    fs.writeFileSync(file, Buffer.from(data, 'base64'));
  };
  page.takeCoverage = async () => (await send('Profiler.takePreciseCoverage')).result;
  page.close = async () => {
    cdp.listeners.delete(listener);
    await cdp.send('Target.disposeBrowserContext', { browserContextId });
  };
  return page;
}

export async function launchBrowser() {
  const chrome = await startChrome();
  try {
    const cdp = await connect(chrome.wsUrl);
    return {
      pid: chrome.proc.pid,
      dataDir: chrome.dataDir,
      newPage: (options = {}) => openPage(cdp, options),
      async close() {
        await Promise.race([cdp.send('Browser.close').catch(() => {}), sleep(2000)]);
        cdp.close();
        await Promise.race([chrome.exited, sleep(3000)]);
        chrome.cleanUp();
        await chrome.exited;
      }
    };
  } catch (error) {
    chrome.cleanUp();
    throw error;
  }
}
