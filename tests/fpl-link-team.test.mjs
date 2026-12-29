import {
  BENCH, DEADLINE, ENTRY, STARTING, UNKNOWN_KEY, assertRefused, createLinkWorld
} from './helpers/link-world.mjs';
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

const connected = async (t) => {
  const world = await createLinkWorld(t);
  return { world, key: await world.connect() };
};
const elements = (picks) => picks.map((p) => p.element);

describe('loading the team', () => {
  test('returns the squad in pitch order with names, clubs and the deadline', async (t) => {
    const { world, key } = await connected(t);
    world.fpl.picks.reverse();
    const { status, body } = await world.post('/team', { key });
    assert.equal(status, 200);
    assert.equal(body.entry_id, ENTRY);
    assert.equal(body.event, 17);
    assert.equal(body.deadline, DEADLINE);
    assert.deepEqual(elements(body.picks), [...STARTING, ...BENCH]);
    assert.deepEqual(body.picks.map((p) => p.starting), [...Array(11).fill(true), ...Array(4).fill(false)]);
    const { web_name, pos, team_short, code } = body.picks[0];
    assert.deepEqual({ web_name, pos, team_short, code }, { web_name: 'P1', pos: 'GKP', team_short: 'ARS', code: 1001 });
  });

  test('expected points are matched by player code, null when unknown', async (t) => {
    const { world, key } = await connected(t);
    world.league.epByCode = { 1011: 4.2, 12: 9.9 };
    const { body } = await world.post('/team', { key });
    const ep = Object.fromEntries(body.picks.map((p) => [p.element, p.ep_next]));
    assert.equal(ep[11], 4.2);
    assert.equal(ep[12], null, 'an element id must not match a code');
  });

  test('a double gameweek lists both opponents in kickoff order', async (t) => {
    const { world, key } = await connected(t);
    const { body } = await world.post('/team', { key });
    assert.ok(body.picks.every((p) => p.opponent_label === 'CHE (H), LIV (A)'), body.picks[0].opponent_label);
  });

  test('a blank gameweek shows a dash', async (t) => {
    const { world, key } = await connected(t);
    world.league.fixtures = [{ event: 17, team_h: 2, team_a: 4, kickoff_time: '2026-12-26T15:00:00Z' }];
    const { body } = await world.post('/team', { key });
    assert.ok(body.picks.every((p) => p.opponent_label === '-'));
  });

  test('the team still loads without the fixture list, labels are null', async (t) => {
    const { world, key } = await connected(t);
    world.league.fixturesDown = true;
    const { status, body } = await world.post('/team', { key });
    assert.equal(status, 200);
    assert.equal(body.picks.length, 15);
    assert.ok(body.picks.every((p) => p.opponent_label === null));
  });
});

describe('saving the team', () => {
  test('a formation change is sent in position order and read back', async (t) => {
    const { world, key } = await connected(t);
    // 4-4-2 to 4-3-3: midfielder 24 out, forward 33 in, deliberately unsorted
    const { status, body } = await world.post('/team/save', {
      key,
      starting: [33, 1, 11, 12, 13, 14, 21, 22, 23, 31, 32],
      bench: [2, 15, 25, 24]
    });
    assert.equal(status, 200, body.error);
    const order = [1, 11, 12, 13, 14, 21, 22, 23, 33, 31, 32, 2, 15, 25, 24];
    assert.deepEqual(world.fpl.posts, [
      {
        path: `/entry/${ENTRY}/my-team`,
        body: {
          picks: order.map((element, i) => ({
            element,
            position: i + 1,
            is_captain: false,
            is_vice_captain: false
          }))
        }
      }
    ]);
    assert.deepEqual(elements(body.picks), order);
    assert.equal(body.picks.find((p) => p.element === 33).starting, true);
    assert.equal(body.picks.find((p) => p.element === 24).starting, false);
  });

  test('the captain flags FPL has are sent back unchanged', async (t) => {
    const { world, key } = await connected(t);
    const flag = (id, name) => {
      world.fpl.picks.find((p) => p.element === id)[name] = true;
    };
    flag(22, 'is_captain');
    flag(24, 'is_vice_captain');
    const { status } = await world.post('/team/save', {
      key, starting: [1, 11, 12, 13, 14, 21, 22, 23, 31, 32, 33], bench: [2, 15, 25, 24]
    });
    assert.equal(status, 200);
    const [{ body }] = world.fpl.posts;
    const withFlag = (name) => body.picks.filter((p) => p[name] === true).map((p) => p.element);
    assert.deepEqual([withFlag('is_captain'), withFlag('is_vice_captain')], [[22], [24]]);
    assert.ok(body.picks.every((p) => typeof p.is_captain === 'boolean' && typeof p.is_vice_captain === 'boolean'));
  });

  for (const [name, starting, bench] of [
    ['two defenders', [1, 11, 12, 21, 22, 23, 24, 25, 31, 32, 33], [2, 13, 14, 15]],
    ['two goalkeepers in the XI', [1, 2, 11, 12, 13, 21, 22, 23, 31, 32, 33], [14, 15, 25, 24]],
    ['a goalkeeper who is not the first substitute', STARTING, [15, 2, 25, 33]],
    ['a player listed twice', [1, 11, 12, 13, 14, 21, 22, 23, 31, 32, 32], [2, 15, 25, 24]],
    ['too few players', [1, 11, 12, 13], [2]],
    ['ids sent as text', ['1', ...STARTING.slice(1)], BENCH]
  ]) {
    test(`${name}: refused, nothing sent to FPL`, async (t) => {
      const { world, key } = await connected(t);
      assertRefused(await world.post('/team/save', { key, starting, bench }), 400, 'invalid_team');
      assert.equal(world.fpl.posts.length, 0);
    });
  }

  test('a player no longer in the squad means the page is stale', async (t) => {
    const { world, key } = await connected(t);
    const starting = STARTING.map((id) => (id === 32 ? 34 : id));
    assertRefused(await world.post('/team/save', { key, starting, bench: BENCH }), 409, 'stale_team');
    assert.equal(world.fpl.posts.length, 0);
  });

  test('FPL answering 200 without applying the save is an error', async (t) => {
    const { world, key } = await connected(t);
    world.fpl.ignoreSaves = true;
    const res = await world.post('/team/save', {
      key,
      starting: [1, 11, 12, 13, 14, 21, 22, 23, 31, 32, 33],
      bench: [2, 15, 25, 24]
    });
    assertRefused(res, 502, 'upstream', /does not match/);
  });

  test('a malformed team is refused before the link is even looked up', async (t) => {
    const world = await createLinkWorld(t);
    assertRefused(await world.post('/team/save', { key: UNKNOWN_KEY, starting: [], bench: [] }), 400, 'invalid_team');
  });
});
