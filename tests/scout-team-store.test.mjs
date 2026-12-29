// The Scout team when its store or FPL's live data is damaged.
import { LEAGUE_ID, SCOUT_STORE } from './helpers/env.mjs';
import { FREE_XI, createScoutWorld } from './helpers/scout-world.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';

test('a store that cannot be read is reported, and never overwritten', async (t) => {
  const world = createScoutWorld(t);
  fs.writeFileSync(SCOUT_STORE, '{ half a file');
  const view = await world.view();
  assert.equal(view.next.event, 17, 'the next team is still shown');
  assert.equal(view.history_error, true);
  assert.deepEqual([view.history, view.season], [[], null]);
  assert.equal(fs.readFileSync(SCOUT_STORE, 'utf8'), '{ half a file');
  await assert.rejects(world.saveSnapshot());
});

test('saved squads of other leagues stay', async (t) => {
  const world = createScoutWorld(t);
  const other = { 5: { event: 5, squad: [] } };
  fs.writeFileSync(SCOUT_STORE, JSON.stringify({ 999: other }));
  await world.saveSnapshot();
  const store = JSON.parse(fs.readFileSync(SCOUT_STORE, 'utf8'));
  assert.deepEqual(store[999], other);
  assert.equal(store[LEAGUE_ID][17].squad.length, 15);
});

test('without expected points there is still a legal team', async (t) => {
  const world = createScoutWorld(t);
  world.xp = {};
  const { next } = await world.view();
  assert.equal(next.xi.length, FREE_XI.length);
});
