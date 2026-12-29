// The installed app's service worker in the real browser. All other browser
// tests run without it.
import { browserTest } from '../helpers/browser-app.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';

/** Waits for the worker, then opens the page anew: on a first visit the app reloads itself at some point. */
async function inControl(page, world) {
  await page.waitFor(() => !!navigator.serviceWorker.controller);
  await page.goto(`${world.origin}/?controlled`);
  await page.waitFor(() => location.search === '?controlled' && !!navigator.serviceWorker.controller && !!window.app);
}
const cached = (page) =>
  page.evaluate(async () => {
    const names = await caches.keys();
    const requests = await (await caches.open(names[0])).keys();
    return { names, paths: requests.map((r) => r.url.slice(location.origin.length)) };
  });

browserTest('takes over the page and stores the app, but no API answers', async ({ open, world }) => {
  const page = await open({ serviceWorker: true });
  await inControl(page, world);
  const { names, paths } = await cached(page);
  assert.equal(names.length, 1);
  assert.match(names[0], /^fpl-draft-v\d+$/);
  for (const needed of ['/', '/static/app.js', '/static/styles.css', '/static/manifest.json']) {
    assert.ok(paths.includes(needed), `${needed} is not stored`);
  }
  assert.deepEqual(paths.filter((p) => p.startsWith('/api/')), []);
});

browserTest('the app opens with the server gone', async ({ open, world }) => {
  const page = await open({ serviceWorker: true });
  page.expectsConsoleErrors = true;
  await inControl(page, world);
  await world.stopServer();
  await page.goto('about:blank');
  await page.goto(`${world.origin}/`);
  await page.see('.header h1', 'FPL Draft Tracker');
  await page.see('.tab', 'Standings');
  await page.waitFor(() => !!window.app && document.readyState === 'complete');
  // The page's own check for a newer worker fails too, and must not be reported
  // as an error; updates run one after another, so by now that one is over
  await page.evaluate(() => navigator.serviceWorker.getRegistration().then((reg) => reg.update()).catch(() => {}));
  assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector('.tabs')).display), 'flex');
  await page.tap('.tab[data-tab="stats"]');
  assert.equal(await page.hash(), '#stats/playerdata');
});

/** The next deploy: another cache name in sw.js, and an app.js that can be told apart */
function deploy(world) {
  const source = (name) => fs.readFileSync(new URL(`../../static/${name}`, import.meta.url), 'utf8');
  const type = 'text/javascript';
  world.files.set('/sw.js', { type, body: source('sw.js').replace(/fpl-draft-v\d+/, 'fpl-draft-v9999') });
  world.files.set('/static/app.js', { type, body: `window.nextVersion = true;\n${source('app.js')}` });
}
const settled = async (page) => {
  // A reload, if any, has started by the time a second round trip is over
  await page.evaluate(() => fetch('/api/config').then((r) => r.json())).catch(() => {});
  await page.waitFor(() => document.readyState === 'complete' && !!window.app);
};
const openedBy = (page) => page.evaluate(() => performance.getEntriesByType('navigation')[0].type);

// controllerchange fires when the very first worker claims the page as well,
// not only when a new version replaces an old one
browserTest('the first visit is not interrupted by a reload, what was typed stays', async ({ open }) => {
  const page = await open({ league: null, serviceWorker: true });
  await page.type('#chooserLeagueId', '4242');
  await page.waitFor(() => navigator.serviceWorker.ready.then(() => !!navigator.serviceWorker.controller));
  await settled(page);
  assert.equal(await openedBy(page), 'navigate');
  assert.equal(await page.evaluate(() => document.getElementById('chooserLeagueId').value), '4242');
});

browserTest('a new deploy replaces the version that is stored: one reload, then the new app', async ({ open, world }) => {
  const page = await open({ serviceWorker: true });
  await inControl(page, world);
  assert.equal(await page.evaluate(() => window.nextVersion), undefined);

  deploy(world);
  const starts = [];
  page.onNavigated = (url) => starts.push(url);
  await page.goto(`${world.origin}/`);
  // The stored old app opens first; it finds the new worker and reloads itself
  await page.waitFor(() => window.nextVersion && !!window.app);
  assert.equal(await openedBy(page), 'reload');
  assert.deepEqual((await cached(page)).names, ['fpl-draft-v9999']);
  await settled(page);
  assert.equal(starts.length, 2, `opened: ${starts}`);
  await page.see('#leagueInfo');
});

browserTest('a deploy found during the very first visit replaces the app too', async ({ open, world }) => {
  const page = await open({ serviceWorker: true });
  await page.waitFor(() => navigator.serviceWorker.ready.then(() => !!navigator.serviceWorker.controller));
  await settled(page);
  assert.equal(await openedBy(page), 'navigate');
  deploy(world);
  await page.evaluate(() => void navigator.serviceWorker.getRegistration().then((reg) => reg.update()));
  await page.waitFor(() => window.nextVersion && !!window.app);
  assert.equal(await openedBy(page), 'reload');
});
