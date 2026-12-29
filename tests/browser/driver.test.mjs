// The Chrome driver itself: whatever happens to a test run, no browser and no
// profile directory may stay behind.
import { launchBrowser, missingForBrowser } from '../helpers/browser.mjs';
import { DOM_CHECKS } from '../helpers/dom-checks.mjs';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

const missing = missingForBrowser();
const options = { timeout: 60_000, skip: missing || (process.platform === 'win32' && 'signals work differently on Windows') };
const driver = new URL('../helpers/browser.mjs', import.meta.url).href;

/** A process that opens Chrome and then ends the way `ending` says. */
async function runAndEnd(ending) {
  const script = `
    const { launchBrowser } = await import(${JSON.stringify(driver)});
    const browser = await launchBrowser();
    await browser.newPage();
    console.log(JSON.stringify({ pid: browser.pid, dataDir: browser.dataDir }));
    ${ending}`;
  const child = spawn(process.execPath, ['--input-type=module', '-e', script], { stdio: ['ignore', 'pipe', 'ignore'] });
  const ended = new Promise((resolve) => child.once('exit', resolve));
  const chrome = await new Promise((resolve, reject) => {
    child.stdout.once('data', (line) => resolve(JSON.parse(line)));
    ended.then(() => reject(new Error('Chrome did not open')));
  });
  return { child, chrome, ended };
}

function groupIsAlive(pid) {
  try {
    process.kill(-pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function assertNothingLeft({ pid, dataDir }) {
  const end = performance.now() + 10_000;
  while (groupIsAlive(pid) || fs.existsSync(dataDir)) {
    assert.ok(performance.now() < end, `left behind: ${groupIsAlive(pid) ? `Chrome ${pid}` : dataDir}`);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

test('closing it', options, async () => {
  const { chrome, ended } = await runAndEnd('await browser.close();');
  assert.equal(await ended, 0);
  await assertNothingLeft(chrome);
});

test('an error nobody caught', options, async () => {
  const { chrome, ended } = await runAndEnd('throw new Error("test failed");');
  assert.equal(await ended, 1);
  await assertNothingLeft(chrome);
});

for (const signal of ['SIGINT', 'SIGTERM', 'SIGKILL']) {
  test(`${signal}${signal === 'SIGINT' ? ' (Ctrl+C)' : ''}`, options, async () => {
    const { child, chrome, ended } = await runAndEnd('setInterval(() => {}, 1000);');
    child.kill(signal);
    await ended;
    await assertNothingLeft(chrome);
  });
}

// Keeps the small DOM of the Node tests honest (tests/app-mini-dom.test.mjs)
test('Chrome agrees with what the Node tests take for granted about the DOM', options, async () => {
  const browser = await launchBrowser();
  try {
    const page = await browser.newPage();
    const actual = {};
    for (const [name, html, check] of DOM_CHECKS) {
      actual[name] = await page.evaluate(`{
        const host = document.createElement('div');
        document.body.replaceChildren(host);
        host.innerHTML = ${JSON.stringify(html)};
        (${check})(host);
      }`);
    }
    assert.deepEqual(actual, Object.fromEntries(DOM_CHECKS.map(([name, , , expected]) => [name, expected])));

    await page.evaluate(() => {
      window.heard = [];
      document.body.innerHTML = '<p><button disabled><b>inside</b></button></p><p><button><i>inside</i></button></p>';
      document.body.addEventListener('click', (e) => window.heard.push(e.target.tagName));
    });
    await page.tap('b');
    await page.tap('i');
    await page.waitFor('heard.length');
    assert.deepEqual(await page.evaluate('heard'), ['I'], 'a tap inside a disabled button must not count');
  } finally {
    await browser.close();
  }
});
