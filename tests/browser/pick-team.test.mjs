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
