// Pick team with a connected account. Nightjar FC lines up 4-4-2:
//   Bramley / Corley Dalmann Lorton Dalwick / Fenley Pelley Fenado Garwick /
//   Holley Roston, bench Kesberg (GK) Corini (DEF) Fenini (MID) Holini (FWD)
import { browserTest } from '../helpers/browser-app.mjs';
import assert from 'node:assert/strict';

const TILE = '#fplViewCard .player-card';
const namesIn = (page, selector) => page.texts(`#fplViewCard ${selector} .player-name-tag`);
const openPick = async (open, options) => {
  const page = await open({ hash: '#live/pick', connected: true, ...options });
  await page.waitFor((sel) => document.querySelectorAll(sel).length === 15, TILE);
  return page;
};
const idsOf = (world, names) => names.map((name) => world.squadOf(3001).find((id) => world.player(id).web_name === name));

browserTest('shows the squad for the next gameweek with expected points and opponents', async ({ open }) => {
  const page = await openPick(open);
  assert.deepEqual(await page.texts('#fplViewCard .fpl-view-header > *'), ['Gameweek 18', 'Deadline Fri, Dec 18, 06:30 PM']);
  assert.deepEqual(await namesIn(page, '.pitch-row.mid'), ['Fenley', 'Pelley', 'Fenado', 'Garwick']);
  assert.deepEqual(await page.texts('#fplViewCard .fpl-bench-slot > span:first-child'), ['GK', '1', '2', '3']);
  const xp = (await page.texts('#fplViewCard .fpl-pick-ep')).map((t) => parseFloat(t));
  assert.equal(xp.length, 15);
  const [total] = await page.texts('#fplViewCard .pitch-points');
  assert.equal(parseFloat(total).toFixed(1), xp.slice(0, 11).reduce((a, b) => a + b).toFixed(1));
  const opponents = await page.texts('#fplViewCard .fixture-display');
  assert.equal(opponents.length, 15);
  for (const opponent of opponents) assert.match(opponent, /^[A-Z]{3} \([HA]\)$/);
});

browserTest('choosing a player lights up legal swaps and dims the rest', async ({ open }) => {
  const page = await openPick(open);
  const targets = () => namesIn(page, '.is-target');
  await page.tap(TILE, 'Kesberg');
  assert.deepEqual(await targets(), ['Bramley']);
  assert.equal(await page.count(`${TILE}.is-dimmed`), 13);
  await page.see('.fpl-hint', 'Tap a highlighted player to swap');

  // Somebody not lit up is chosen instead: a defender can leave for any
  // outfield substitute, that keeps three at the back
  await page.tap(TILE, 'Dalwick');
  assert.deepEqual(await targets(), ['Corini', 'Fenini', 'Holini']);
  await page.tap(TILE, 'Dalwick');
  assert.equal(await page.count(`${TILE}.is-target, ${TILE}.is-dimmed`), 0);
});

const CARD = '#playerModal.is-card .player-modal-content';
const cardOf = async (page, name) => {
  await page.see(CARD);
  await page.see('#playerCardDetails h4', 'Next fixtures');
  const [title] = await page.texts('#playerCardHeader h3');
  assert.ok(title.endsWith(name), `wanted the card of ${name}, got ${title}`);
};

browserTest('a finger held on a player opens his card instead of starting a swap', async ({ open }) => {
  const page = await openPick(open);
  await page.see('.fpl-hint', 'Hold for details');
  // Read a moment later: by then every listener has had its say
  await page.evaluate(() => {
    window.menus = [];
    const note = (e) => setTimeout(() => window.menus.push(e.defaultPrevented));
    window.addEventListener('contextmenu', note, true);
  });
  await page.hold(TILE, 'Fenado', 1500);
  await cardOf(page, 'Fenado');
  // The card opens under the finger: Chrome's own long press then lands on
  // the card and must not bring up the browser's menu or select a word
  const { menus, selected } = await page.evaluate(() => ({ menus: window.menus, selected: getSelection().toString() }));
  assert.ok(menus.length > 0, 'this test is only worth something if Chrome sends its long press');
  assert.deepEqual(menus.filter((prevented) => !prevented), []);
  assert.equal(selected, '');
  assert.equal(
    await page.evaluate(() => getComputedStyle(document.querySelector('#playerCardHeader h3')).userSelect),
    'none'
  );
  // Lifting the finger must neither close the card nor count as a tap
  await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 400)));
  assert.equal(await page.isVisible(CARD), true);
  assert.equal(await page.count(`${TILE}.is-selected`), 0);
  assert.equal(await page.isVisible('.player-card-footer'), false);

  await page.tap('.player-modal-close');
  await page.gone(CARD);
  assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector('.fpl-view-header h3')).userSelect), 'auto');
  await page.tap(TILE, 'Fenado');
  assert.deepEqual(await namesIn(page, '.is-selected'), ['Fenado']);
  assert.deepEqual(page.exceptions, []);
});

browserTest('a quick tap on a player stays a tap', async ({ open }) => {
  const page = await openPick(open);
  await page.hold(TILE, 'Fenado', 150);
  await page.see(`${TILE}.is-selected`, 'Fenado');
  await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 700)));
  assert.equal(await page.isVisible(CARD), false);
});

browserTest('with a mouse the right button opens the card and the left one still swaps', async ({ open }) => {
  const page = await openPick(open, { width: 1280, height: 900, mobile: false });
  await page.see('.fpl-hint', 'Right click for details');
  await page.rightClick(TILE, 'Kesberg');
  await cardOf(page, 'Kesberg');
  assert.equal(await page.count(`${TILE}.is-selected`), 0);
  await page.press('Escape');
  await page.gone(CARD);
  assert.equal(
    await page.evaluate(() => document.activeElement.querySelector('.player-name-tag')?.textContent),
    'Kesberg',
    'focus goes back to the tile'
  );
  await page.tap(TILE, 'Kesberg');
  assert.deepEqual(await namesIn(page, '.is-target'), ['Bramley']);
});

browserTest('a swap is kept on the page until Save sends the whole team to FPL', async ({ open, world }) => {
  const page = await openPick(open);
  assert.equal(await page.isVisible('.fpl-bar'), false);
  await page.tap(TILE, 'Holley');
  await page.tap(TILE, 'Corini');
  assert.deepEqual(await page.texts('#fplViewCard .pitch-formation'), ['5-4-1']);
  await page.see('.fpl-bar', 'Not saved on FPL yet');
  assert.deepEqual(world.fpl.posts, []);

  await page.tap('[data-fpl-action="save-pick"]');
  await page.see('.fpl-link-success', 'Saved on FPL');
  await page.gone('[data-fpl-action="save-pick"]');
  const [{ body }] = page.calls('/api/fpl/team/save');
  assert.deepEqual(body, {
    key: await page.storage('fpl_link_3001'),
    // Corini takes Holley's place in the list
    starting: idsOf(world, ['Bramley', 'Corley', 'Dalmann', 'Lorton', 'Dalwick', 'Fenley', 'Pelley', 'Fenado', 'Garwick', 'Corini', 'Roston']),
    bench: idsOf(world, ['Kesberg', 'Holley', 'Fenini', 'Holini'])
  });
  const onFpl = [...world.fpl.picks].sort((a, b) => a.position - b.position).map((p) => p.element);
  assert.deepEqual(onFpl.slice(11), body.bench);
});

browserTest('the order of the bench can be changed, the goalkeeper stays first', async ({ open }) => {
  const page = await openPick(open);
  await page.tap(TILE, 'Corini');
  await page.tap(TILE, 'Holini');
  assert.deepEqual(await namesIn(page, '.fpl-bench-slot'), ['Kesberg', 'Holini', 'Fenini', 'Corini']);
  await page.see('.fpl-bar', 'Not saved on FPL yet');
});

browserTest('Reset brings back the team from FPL', async ({ open }) => {
  const page = await openPick(open);
  const before = await namesIn(page, '');
  await page.tap(TILE, 'Bramley');
  await page.tap(TILE, 'Kesberg');
  assert.notDeepEqual(await namesIn(page, ''), before);
  await page.tap('[data-fpl-action="reset-pick"]');
  await page.gone('.fpl-bar');
  assert.deepEqual(await namesIn(page, ''), before);
});

browserTest('unsaved changes survive a look at another tab', async ({ open }) => {
  const page = await openPick(open);
  await page.tap(TILE, 'Bramley');
  await page.tap(TILE, 'Kesberg');
  await page.tap('.sub-tab[data-subtab="scout"]');
  await page.see('.scout-summary');
  await page.tap('.tab[data-tab="games"]');
  await page.see('.game-row');
  await page.tap('.tab[data-tab="live"]');
  await page.tap('.sub-tab[data-subtab="pick"]');
  await page.see('.fpl-bar', 'Not saved on FPL yet');
  assert.deepEqual(await namesIn(page, '.pitch-row.gk'), ['Kesberg']);
});

browserTest('a squad that changed on FPL meanwhile is reloaded instead of overwritten', async ({ open, world }) => {
  const page = await openPick(open);
  const newcomer = world.freeAgents(4)[0];
  const [out] = idsOf(world, ['Holini']);
  world.fpl.picks = world.fpl.picks.map((pick) => (pick.element === out ? { ...pick, element: newcomer.id } : pick));
  await page.tap(TILE, 'Bramley');
  await page.tap(TILE, 'Kesberg');
  await page.tap('[data-fpl-action="save-pick"]');
  await page.see('.fpl-link-error', 'Your squad on FPL has changed since this page loaded');
  await page.see(TILE, newcomer.web_name);
  assert.deepEqual(world.fpl.posts, []);
});

browserTest('a save FPL refuses keeps the changes on the page', async ({ open }) => {
  const page = await openPick(open);
  page.stub('/api/fpl/team/save', () => ({ status: 502, json: { error: 'FPL refused to save your team (500).', code: 'upstream' } }));
  await page.tap(TILE, 'Bramley');
  await page.tap(TILE, 'Kesberg');
  await page.tap('[data-fpl-action="save-pick"]');
  await page.see('.fpl-link-error', 'FPL refused to save your team');
  await page.see('[data-fpl-action="save-pick"]', 'Save on FPL');
  assert.deepEqual(await namesIn(page, '.pitch-row.gk'), ['Kesberg']);
});

browserTest('a team that failed to load can be tried again', async ({ open }) => {
  let down = true;
  const page = await open({
    hash: '#live/pick',
    connected: true,
    stubs: { '/api/fpl/team': () => down && { status: 502, json: { error: 'FPL is updating', code: 'upstream' } } }
  });
  await page.see('#fplViewCard .fpl-link-error', 'FPL is updating');
  down = false;
  await page.tap('[data-fpl-action="reload-team"]');
  await page.see(TILE);
});
