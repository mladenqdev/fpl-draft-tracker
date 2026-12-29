import { browserTest } from '../helpers/browser-app.mjs';
import assert from 'node:assert/strict';

const openWaivers = async (open) => {
  const page = await open({ hash: '#live/waivers', connected: true });
  await page.see('#fplViewCard .fpl-view-header h3', 'GW18');
  return page;
};
const claims = (page) =>
  page.evaluate(() =>
    [...document.querySelectorAll('.fpl-claims li')].map((li) =>
      [...li.querySelectorAll('.fpl-player-name')].map((el) => el.textContent).join(' for ')
    )
  );
/** Picker, player card, "Choose", then who goes out. */
async function choose(page, playerIn) {
  await page.type('#fplPickerSearch', playerIn);
  await page.waitFor(() => document.querySelectorAll('#fplPickerResults .fpl-row').length === 1);
  await page.tap('#fplPickerResults .fpl-row', playerIn);
  await page.see('#playerCardDetails h4', 'Next fixtures');
  await page.tap('[data-card-action="choose"]', `Choose ${playerIn}`);
  await page.see('#fplViewCard h3', 'Who goes out?');
}
async function claim(page, playerIn, playerOut) {
  await page.tap('[data-fpl-action="picker-open"]');
  await choose(page, playerIn);
  await page.tap('[data-fpl-action="pick-out"]', playerOut);
  await page.gone('[data-fpl-action="pick-out"]');
}
const mine = (world, name) => world.squadOf(3001).find((id) => world.player(id).web_name === name);

browserTest('two claims, put in order and saved', async ({ open, world }) => {
  const page = await openWaivers(open);
  assert.deepEqual(await page.texts('.fpl-order li'), ['1. Offside Again', '2. The Unstoppable Wanderers', '3. Nightjar FC']);
  await page.see('.empty-state', 'No claims yet.');
  const defender = world.freeAgents(2)[0];
  const midfielder = world.freeAgents(3)[0];
  await claim(page, defender.web_name, 'Corini');
  await claim(page, midfielder.web_name, 'Fenini');
  assert.deepEqual(await claims(page), [`${defender.web_name} for Corini`, `${midfielder.web_name} for Fenini`]);

  await page.tap('[data-fpl-action="claim-up"][data-id="1"]');
  assert.deepEqual(await claims(page), [`${midfielder.web_name} for Fenini`, `${defender.web_name} for Corini`]);
  assert.deepEqual(world.fpl.posts, []);
  await page.tap('[data-fpl-action="save-waivers"]');
  await page.see('.fpl-link-success', 'Saved on FPL');
  await page.gone('[data-fpl-action="save-waivers"]');

  const wanted = [
    { element_in: midfielder.id, element_out: mine(world, 'Fenini') },
    { element_in: defender.id, element_out: mine(world, 'Corini') }
  ];
  const [{ body }] = page.calls('/api/fpl/waivers/save');
  assert.deepEqual(body, { key: await page.storage('fpl_link_3001'), claims: wanted });
  assert.deepEqual(world.fpl.waivers.map(({ element_in, element_out }) => ({ element_in, element_out })), wanted);
});

browserTest('Undo and × take claims back', async ({ open, world }) => {
  const [first, second] = world.freeAgents(2);
  world.fpl.waivers = [
    { id: 1, element_in: first.id, element_out: mine(world, 'Corini'), priority: 1 },
    { id: 2, element_in: second.id, element_out: mine(world, 'Corini'), priority: 2 }
  ];
  const page = await openWaivers(open);
  const saved = [`${first.web_name} for Corini`, `${second.web_name} for Corini`];
  assert.deepEqual(await claims(page), saved);
  await page.tap('[data-fpl-action="claim-remove"][data-id="0"]');
  assert.deepEqual(await claims(page), [saved[1]]);
  await page.tap('[data-fpl-action="reset-waivers"]');
  assert.deepEqual(await claims(page), saved);
  await page.gone('.fpl-bar');
});

browserTest('only players of the same position can go out, a pair cannot be claimed twice', async ({ open, world }) => {
  const page = await openWaivers(open);
  const forward = world.freeAgents(4)[0].web_name;
  await claim(page, forward, 'Holini');
  await page.tap('[data-fpl-action="picker-open"]');
  await choose(page, forward);
  assert.deepEqual(await page.texts('.fpl-rows .fpl-player-name'), ['Holley', 'Roston', 'Holini']);
  assert.deepEqual(
    await page.evaluate(() => [...document.querySelectorAll('.fpl-rows .fpl-row')].map((row) => row.disabled)),
    [false, false, true]
  );
  await page.see('.fpl-row', 'Already claimed');
});

browserTest('the free agent list filters, sorts and finds names without their accents', async ({ open, world }) => {
  const page = await openWaivers(open);
  await page.tap('[data-fpl-action="picker-open"]');
  await page.see('#fplPickerResults .fpl-row');
  assert.equal(await page.count('#fplPickerResults .fpl-row'), 30);
  await page.tap('[data-fpl-action="picker-more"]');
  assert.equal(await page.count('#fplPickerResults .fpl-row'), 60);

  await page.tap('[data-fpl-action="picker-pos"][data-pos="GKP"]');
  assert.deepEqual([...new Set(await page.texts('#fplPickerResults .player-pos'))], ['GKP']);
  await page.choose('#fplPickerSort', 'total_points');
  await page.see('.fpl-stat.is-sorted', 'Pts');
  const points = (await page.texts('#fplPickerResults .fpl-row .fpl-stat.is-sorted')).map(Number);
  assert.deepEqual(points, [...points].sort((a, b) => b - a));

  await page.tap('[data-fpl-action="picker-pos"][data-pos="ALL"]');
  const accented = [2, 3, 4].flatMap(world.freeAgents).find((p) => p.web_name.endsWith('ović'));
  await page.type('#fplPickerSearch', accented.web_name.replace('ć', 'c').toUpperCase());
  await page.waitFor(() => document.querySelectorAll('#fplPickerResults .fpl-row').length === 1);
  await page.see('#fplPickerResults .fpl-player-name', accented.web_name);
  assert.equal(await page.evaluate(() => document.activeElement.id), 'fplPickerSearch');
});

browserTest('leaving the card without choosing keeps the list where it was', async ({ open }) => {
  const page = await openWaivers(open);
  await page.tap('[data-fpl-action="picker-open"]');
  await page.tap('#fplPickerResults .fpl-row:nth-child(12)');
  await page.see('#playerCardDetails h4');
  const scrolled = await page.evaluate('scrollY');
  await page.press('Escape');
  await page.gone('#playerModal');
  assert.equal(await page.evaluate('scrollY'), scrolled);
  assert.equal(
    await page.evaluate(() => [...document.querySelectorAll('#fplPickerResults .fpl-row')].indexOf(document.activeElement)),
    11
  );
  await page.tap('[data-fpl-action="picker-close"]');
  await page.see('#fplViewCard h4', 'Your claims');
});

browserTest('after the waivers ran a player is signed at once, after a confirmation', async ({ open, world }) => {
  world.game.waivers_processed = true;
  const page = await openWaivers(open);
  await page.see('#fplViewCard h3', 'Free agency · GW18');
  const keeper = world.freeAgents(1)[0];
  const out = mine(world, 'Kesberg');
  await page.tap('[data-fpl-action="picker-open"]', 'Sign a free agent');
  await choose(page, keeper.web_name);
  await page.tap('[data-fpl-action="pick-out"]', 'Kesberg');
  await page.see('.fpl-confirm-text', `Sign ${keeper.web_name} for Kesberg now?`);
  await page.see('.fpl-hint', 'cannot be undone');
  assert.deepEqual(world.fpl.posts, []);

  await page.tap('[data-fpl-action="picker-back"]');
  await page.tap('[data-fpl-action="pick-out"]', 'Kesberg');
  await page.tap('[data-fpl-action="sign"]');
  await page.see('.fpl-link-success', `Signed ${keeper.web_name} for Kesberg`);
  assert.deepEqual(world.fpl.posts.map((p) => p.body), [[{ element_in: keeper.id, element_out: out }]]);

  await page.tap('.sub-tab[data-subtab="pick"]');
  await page.see('.fpl-bench-slot .player-name-tag', keeper.web_name);
});

browserTest('a player somebody else was quicker to sign sends you back to the list', async ({ open, world }) => {
  world.game.waivers_processed = true;
  const keeper = world.freeAgents(1)[0];
  world.fpl.takenPlayers = [keeper.id];
  const page = await openWaivers(open);
  await page.tap('[data-fpl-action="picker-open"]');
  await choose(page, keeper.web_name);
  await page.tap('[data-fpl-action="pick-out"]', 'Kesberg');
  await page.tap('[data-fpl-action="sign"]');
  await page.see('.fpl-link-error', `${keeper.web_name} is not available any more.`);
  await page.see('#fplPickerResults .fpl-row');
});

browserTest('this week’s processed claims say which were accepted', async ({ open, world }) => {
  world.game.waivers_processed = true;
  const [got, missed] = world.freeAgents(3);
  world.fpl.waivers = [
    { id: 1, element_in: got.id, element_out: mine(world, 'Fenini'), priority: 1, result: 'a' },
    { id: 2, element_in: missed.id, element_out: mine(world, 'Garwick'), priority: 2, result: 'di' }
  ];
  const page = await openWaivers(open);
  await page.see('#fplViewCard h4', "This week's waivers");
  assert.deepEqual(await claims(page), [`${got.web_name} for Fenini`, `${missed.web_name} for Garwick`]);
  assert.deepEqual(await page.texts('.fpl-claim-result'), ['Accepted', 'Not accepted']);
});

browserTest('while FPL processes the gameweek transfers are closed', async ({ open, world }) => {
  world.game.processing_status = 'r';
  const page = await openWaivers(open);
  await page.see('#fplViewCard .empty-state', 'Transfers are closed right now');
  assert.equal(await page.isVisible('[data-fpl-action="picker-open"]'), false);
});

browserTest('a claim can be moved down, the last one cannot', async ({ open, world }) => {
  const [first, second] = world.freeAgents(2);
  world.fpl.waivers = [first, second].map((p, i) => ({ id: i + 1, element_in: p.id, element_out: mine(world, 'Corini'), priority: i + 1 }));
  const page = await openWaivers(open);
  const names = [first, second].map((p) => `${p.web_name} for Corini`);
  assert.deepEqual(await claims(page), names);
  assert.equal(await page.evaluate(() => document.querySelector('[data-fpl-action="claim-down"][data-id="1"]').disabled), true);
  await page.tap('[data-fpl-action="claim-down"][data-id="0"]');
  assert.deepEqual(await claims(page), [...names].reverse());
  await page.tap('[data-fpl-action="save-waivers"]');
  await page.see('.fpl-link-success', 'Saved on FPL');
  assert.deepEqual(world.fpl.waivers.map((w) => w.element_in), [second.id, first.id]);
});

browserTest('transactions and free agents that failed to load can be tried again', async ({ open }) => {
  let down = true;
  const refuse = () => down && { status: 502, json: { error: 'FPL is updating', code: 'upstream' } };
  const page = await open({
    hash: '#live/waivers',
    connected: true,
    stubs: { '/api/fpl/transactions': refuse, '/api/fpl/free-agents/4242': refuse }
  });
  await page.see('#fplViewCard .fpl-link-error', 'FPL is updating');
  down = false;
  await page.tap('[data-fpl-action="reload-waivers"]');
  await page.see('#fplViewCard h4', 'Your claims');
  down = true;
  await page.tap('[data-fpl-action="picker-open"]');
  await page.see('#fplPickerResults .fpl-link-error', 'FPL is updating');
  down = false;
  await page.tap('[data-fpl-action="picker-reload"]');
  await page.see('#fplPickerResults .fpl-row');
});
