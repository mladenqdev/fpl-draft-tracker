import { browserTest } from '../helpers/browser-app.mjs';
import assert from 'node:assert/strict';

const openScout = async (open, options) => {
  const page = await open({ hash: '#live/scout', ...options });
  await page.see('.scout-summary');
  return page;
};
const cells = (page, selector) =>
  page.evaluate((sel) => [...document.querySelectorAll(sel)].map((row) => [...row.children].map((el) => el.textContent.trim()).join(' | ')), selector);

browserTest('starts with the best free agents for the next gameweek', async ({ open }) => {
  const page = await openScout(open);
  assert.deepEqual(await page.texts('.scout-weeks .filter-chip'), ['18 · next', '17', '16', '15']);
  assert.deepEqual(await page.texts('.scout-weeks [aria-pressed="true"]'), ['18 · next']);
  assert.equal(await page.count('#scoutTeamSection .player-card'), 15);
  assert.equal(await page.count('#scoutTeamSection .pitch .fpl-pick-ep'), 11);
  assert.deepEqual(await page.texts('.fpl-bench-slot > span:first-child'), ['Sub GK', '1st sub', '2nd sub', '3rd sub']);
  // The same sum in the verdict, in the summary and on the pitch
  const total = (await page.texts('#scoutTeamSection .pitch .fpl-pick-ep')).reduce((sum, text) => sum + parseFloat(text), 0);
  assert.equal((await page.texts('.scout-verdict strong'))[0], `${total.toFixed(1)} xP`);
  assert.equal((await page.texts('.scout-summary strong'))[1], total.toFixed(1));
});

browserTest('a past gameweek shows points and how each manager did against them', async ({ open }) => {
  const page = await openScout(open);
  await page.tap('.scout-weeks .filter-chip', '16');
  await page.see('#scoutTeamSection .fpl-view-header p', 'Gameweek 16');
  assert.deepEqual(await page.texts('.scout-weeks [aria-pressed="true"]'), ['16']);
  assert.equal(await page.count('#scoutTeamSection .pitch .fpl-pick-ep'), 0);
  const scout = Number((await page.texts('.scout-summary strong'))[1]);
  const onPitch = (await page.texts('#scoutTeamSection .pitch .player-points-tag')).map(Number);
  assert.equal(onPitch.reduce((a, b) => a + b), scout);
  const managers = await cells(page, '.scout-managers li');
  assert.equal(managers.length, 3);
  for (const row of managers) {
    const [, points, verdict] = row.split(' | ');
    const expected = Number(points) > scout ? 'Beat the Scout' : Number(points) < scout ? 'Lost to the Scout' : 'Level with the Scout';
    assert.equal(verdict, expected);
  }
  await page.tap('.scout-weeks .filter-chip', '18 · next');
  await page.see('.scout-note', "today's free agents");
});

browserTest('Man vs Scout adds up the finished gameweeks', async ({ open }) => {
  const page = await openScout(open);
  await page.see('#scoutTeamSection .fpl-view-header p', 'Points are totals over gameweeks 15-17');
  assert.deepEqual(await cells(page, '.scout-table tbody tr'), [
    '1 | Scout team | 213 | - | -',
    '2 | Ines | 121 | 0-3 | -92',
    '3 | Bartholomew | 119 | 0-3 | -94',
    '3 | Tomo | 119 | 0-3 | -94'
  ]);
});

browserTest('a manager whose history is missing is left out, and the table says so', async ({ open, world }) => {
  const path = '/api/league/4242/scout-team';
  const view = await (await fetch(world.origin + path)).json();
  view.history_error = true;
  view.season.managers = view.season.managers.slice(0, 2);
  const page = await openScout(open, { stubs: { [path]: () => ({ json: view }) } });
  assert.equal(await page.count('.scout-table tbody tr'), 3);
  await page.see('.scout-table-note', 'Past results could not be loaded for every manager');
  assert.deepEqual(await page.overflow(), []);
});

browserTest('a gameweek in play is marked and left out of the totals', { during: true }, async ({ open }) => {
  const page = await openScout(open);
  await page.see('#scoutTeamSection .fpl-view-header p', 'Points are totals over gameweeks 15-16');
  await page.tap('.scout-weeks .filter-chip', '17');
  await page.see('#scoutTeamSection .fpl-view-header p', 'Gameweek 17, in progress');
  await page.see('.scout-summary span', 'points so far');
  for (const row of await cells(page, '.scout-managers li')) assert.match(row, /(Ahead of|Behind|Level with) the Scout$/);
});

browserTest('a tap on a player opens his card', async ({ open }) => {
  const page = await openScout(open);
  await page.tap('#scoutTeamSection .player-card', 'Marsen');
  await page.see('#playerCardHeader h3', 'Marsen');
  await page.press('Escape');
  await page.gone('#playerModal');
  assert.equal(await page.evaluate(() => document.activeElement.textContent.includes('Marsen')), true);
});

const place = (page, selector) =>
  page.evaluate((sel) => {
    const { left, right, top, bottom } = document.querySelector(sel).getBoundingClientRect();
    return { left, right, top, bottom };
  }, selector);

browserTest('on a phone the pitch is under the summary, on a wide screen beside it', async ({ open }) => {
  const phone = await openScout(open);
  assert.ok((await place(phone, '.scout-body .pitch-container')).top >= (await place(phone, '.scout-side')).bottom);

  const wide = await openScout(open, { width: 1280, mobile: false });
  const side = await place(wide, '.scout-side');
  const pitch = await place(wide, '.scout-body .pitch-container');
  assert.ok(pitch.left >= side.right || pitch.right <= side.left, JSON.stringify({ side, pitch }));
  assert.ok(pitch.top < side.bottom && side.top < pitch.bottom, JSON.stringify({ side, pitch }));
});

browserTest('a failed load can be tried again', async ({ open }) => {
  const page = await open();
  let down = true;
  page.stub('/api/league/4242/scout-team', () => down && { status: 500, json: { error: 'FPL is updating' } });
  await page.tap('.tab[data-tab="live"]');
  await page.tap('.sub-tab[data-subtab="scout"]');
  await page.see('#scoutTeamSection .fpl-link-error', 'FPL is updating');
  down = false;
  await page.tap('[data-scout-action="reload"]');
  await page.see('.scout-summary');
});
