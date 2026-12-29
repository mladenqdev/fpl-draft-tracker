import { browserTest } from '../helpers/browser-app.mjs';
import assert from 'node:assert/strict';

// Now is Wednesday, December 16, 12:00 UTC; the page is set to Belgrade
const deadlines = (page) =>
  page.evaluate(() =>
    [...document.querySelectorAll('.deadline-item')].map((item) => [...item.children].map((el) => el.textContent.trim()).join(' | '))
  );
const showsGameweek = (page, gw) => page.waitFor((n) => document.getElementById('gamesGw').textContent === String(n), gw);

browserTest('opens on the current gameweek with results by day', async ({ open }) => {
  const page = await open({ hash: '#games' });
  await showsGameweek(page, 17);
  assert.deepEqual(await page.texts('.games-date-header'), ['Saturday, December 12, 2026', 'Sunday, December 13, 2026']);
  assert.equal(await page.count('.game-row.finished'), 10);
  assert.equal((await page.texts('.game-row'))[0].replace(/\s/g, ''), 'NEW22TOT');
});

browserTest('the deadlines follow the gameweek on screen', async ({ open }) => {
  const page = await open({ hash: '#games' });
  await showsGameweek(page, 17);
  assert.deepEqual(await deadlines(page), [
    'GW17 Deadline | Fri, Dec 11, 06:30 PM | Passed',
    'Waivers | Thu, Dec 10, 06:30 PM | Passed'
  ]);

  await page.tap('#nextGw');
  await showsGameweek(page, 18);
  assert.deepEqual(await deadlines(page), [
    'GW18 Deadline | Fri, Dec 18, 06:30 PM | 2d 5h',
    'Waivers | Thu, Dec 17, 06:30 PM | 1d 5h'
  ]);
  assert.equal((await page.texts('.kickoff-time'))[0], '13:30');

  await page.tap('#prevGw');
  await showsGameweek(page, 17);
  assert.match((await deadlines(page))[0], /^GW17 .* Passed$/);
  await page.tap('#prevGw');
  await showsGameweek(page, 16);
  assert.match((await deadlines(page))[0], /^GW16 Deadline \| Fri, Dec 4/);
});

browserTest('there is nothing before gameweek 1 and after 38', async ({ open }) => {
  const page = await open({ hash: '#games' });
  const disabled = () => page.evaluate(() => [document.getElementById('prevGw').disabled, document.getElementById('nextGw').disabled]);
  await showsGameweek(page, 17);
  assert.deepEqual(await disabled(), [false, false]);
  for (const [gw, expected] of [[1, [true, false]], [38, [false, true]]]) {
    await page.evaluate((n) => app.loadGamesData(n), gw);
    await showsGameweek(page, gw);
    assert.deepEqual(await disabled(), expected);
  }
});

browserTest('a gameweek already seen is not fetched again', async ({ open }) => {
  const page = await open({ hash: '#games' });
  await showsGameweek(page, 17);
  for (const [button, gw] of [['#nextGw', 18], ['#nextGw', 19], ['#prevGw', 18]]) {
    await page.tap(button);
    await showsGameweek(page, gw);
  }
  assert.equal(page.calls('/api/games/18').length, 1);
});

browserTest('a finished match opens its stats and closes them again', async ({ open }) => {
  const page = await open({ hash: '#games' });
  await page.tap('.game-row.clickable');
  await page.see('.stat-header', 'Goals Scored');
  assert.deepEqual(
    (await page.texts('.stat-header')).filter((h) => !['Yellow Cards', 'Assists'].includes(h)),
    ['Goals Scored', 'Saves', 'Bonus Points System', 'Bonus Points', 'Defensive Contribution']
  );
  await page.tap('.game-row.clickable');
  await page.gone('.game-stats');
});

browserTest('a match that has not started has no stats to open', async ({ open }) => {
  const page = await open({ hash: '#games' });
  await showsGameweek(page, 17);
  await page.tap('#nextGw');
  await showsGameweek(page, 18);
  assert.equal(await page.count('.game-row'), 10);
  assert.equal(await page.count('.game-row.clickable'), 0);
});

browserTest('during a gameweek: matches over, on and still to come', { during: true }, async ({ open }) => {
  const page = await open({ hash: '#games' });
  await showsGameweek(page, 17);
  assert.equal(await page.count('.game-row.finished'), 5);
  assert.equal(await page.count('.game-row.live'), 3);
  assert.equal(await page.count('.kickoff-time'), 2);
});

browserTest('says so when the fixtures cannot be loaded', async ({ open }) => {
  const page = await open();
  let down = true;
  page.stub('/api/games', () => down && { status: 500, json: { error: 'FPL is updating' } });
  await page.tap('.tab[data-tab="games"]');
  await page.see('.error-state', 'Failed to load fixtures: FPL is updating');
  down = false;
  await page.tap('#gamesContainer .load-error button');
  await showsGameweek(page, 17);
  await page.see('.game-row');
});
