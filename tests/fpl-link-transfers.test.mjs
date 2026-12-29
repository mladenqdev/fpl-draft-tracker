import { LEAGUE_ID } from './helpers/env.mjs';
import {
  BENCH, DEADLINE, ENTRY, STARTING, UNKNOWN_KEY, WAIVERS_TIME, assertRefused, createLinkWorld
} from './helpers/link-world.mjs';
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

const connected = async (t, { freeAgency = false } = {}) => {
  const world = await createLinkWorld(t);
  world.league.game.waivers_processed = freeAgency;
  return { world, key: await world.connect() };
};
const pairs = (claims) => claims.map((c) => [c.element_in, c.element_out]);

const CLAIM = { element_in: 16, element_out: 15 };
const SIGNING = { element_in: 34, element_out: 33 };

describe('transactions view', () => {
  test('shows the mode, times, waiver order, open claims and squad', async (t) => {
    const { world, key } = await connected(t);
    const { status, body } = await world.post('/transactions', { key });
    assert.equal(status, 200);
    assert.equal(body.mode, 'waivers');
    assert.equal(body.waivers_time, WAIVERS_TIME);
    assert.equal(body.deadline, DEADLINE);
    assert.deepEqual(body.waiver_order.map((e) => [e.waiver_pick, e.me]), [[1, false], [2, false], [3, true]]);
    assert.deepEqual(pairs(body.claims), [[26, 25]]);
    assert.equal(body.claims[0].player_in.web_name, 'P26');
    assert.equal(body.claims[0].player_in.pos, 'MID');
    assert.deepEqual(body.squad.map((p) => p.element), [...STARTING, ...BENCH]);
  });

  test('processed claims are listed with their outcome, not as open ones', async (t) => {
    const { world, key } = await connected(t, { freeAgency: true });
    world.fpl.waivers = [
      { element_in: 26, element_out: 25, priority: 1, result: 'a' },
      { element_in: 16, element_out: 15, priority: 2, result: 'di' },
      { element_in: 3, element_out: 2, priority: 3, result: 'p' }
    ];
    const { body } = await world.post('/transactions', { key });
    assert.deepEqual(pairs(body.claims), [[3, 2]]);
    assert.equal(body.claims[0].priority, 1, 'open claims are numbered from 1');
    assert.deepEqual(body.processed.map((c) => [c.player_in.element, c.accepted]), [[26, true], [16, false]]);
  });

  test('an unknown key is refused', async (t) => {
    const world = await createLinkWorld(t);
    assertRefused(await world.post('/transactions', { key: UNKNOWN_KEY }), 401, 'link_invalid');
  });
});

describe('what is open', () => {
  const modeOf = async ({ world, key }) => (await world.post('/transactions', { key })).body.mode;

  test('waivers until FPL has processed them, then free agency', async (t) => {
    const session = await connected(t);
    assert.equal(await modeOf(session), 'waivers');
    session.world.league.game.waivers_processed = true;
    assert.equal(await modeOf(session), 'free_agency');
  });

  test('closed while FPL is processing', async (t) => {
    const session = await connected(t, { freeAgency: true });
    session.world.league.game.processing_status = 'r';
    assert.equal(await modeOf(session), 'closed');
  });

  test('closed once the deadline passes, even if FPL still says open', async (t) => {
    const session = await connected(t, { freeAgency: true });
    session.world.clock.set('2026-12-26T10:59:00Z');
    assert.equal(await modeOf(session), 'free_agency');
    session.world.clock.set(DEADLINE);
    assert.equal(await modeOf(session), 'closed');
  });

  test('closed when there is no next gameweek', async (t) => {
    const session = await connected(t);
    session.world.league.game.next_event = null;
    assert.equal(await modeOf(session), 'closed');
  });

  test('a league without waivers is always in free agency', async (t) => {
    const session = await connected(t);
    session.world.league.transactionMode = 'free';
    assert.equal(await modeOf(session), 'free_agency');
  });
});

describe('saving waiver claims', () => {
  const CLAIMS = [CLAIM, { element_in: 26, element_out: 25 }, { element_in: 26, element_out: 24 }];

  test('the whole list is sent with priorities and read back (FPL answers 201)', async (t) => {
    const { world, key } = await connected(t);
    const { status, body } = await world.post('/waivers/save', { key, claims: CLAIMS });
    assert.equal(status, 200, body.error);
    assert.deepEqual(world.fpl.posts, [
      {
        path: `/draft/entry/${ENTRY}/waivers`,
        body: CLAIMS.map((claim, i) => ({ ...claim, priority: i + 1 }))
      }
    ]);
    assert.deepEqual(pairs(body.claims), pairs(CLAIMS));
    assert.deepEqual(body.claims.map((c) => c.priority), [1, 2, 3]);
  });

  test('an empty list clears the claims', async (t) => {
    const { world, key } = await connected(t);
    const { status, body } = await world.post('/waivers/save', { key, claims: [] });
    assert.equal(status, 200);
    assert.deepEqual(body.claims, []);
    assert.deepEqual(world.fpl.waivers, []);
  });

  for (const [name, claims, message] of [
    ['another position', [{ element_in: 16, element_out: 25 }], /cannot replace/],
    ['a player out who is not in the squad', [{ element_in: 16, element_out: 34 }], /not in your squad/],
    ['a player in who is already in the squad', [{ element_in: 11, element_out: 12 }], /already in your squad/],
    ['the same claim twice', [CLAIM, CLAIM], /listed twice/],
    ['an unknown player', [{ element_in: 999, element_out: 15 }], /does not know/],
    ['something that is not a list', 'x', /Send a list/],
    ['more than 30 claims', Array(31).fill(CLAIM), /at most 30/]
  ]) {
    test(`${name}: refused, nothing sent to FPL`, async (t) => {
      const { world, key } = await connected(t);
      assertRefused(await world.post('/waivers/save', { key, claims }), 400, 'invalid_claims', message);
      assert.equal(world.fpl.posts.length, 0);
    });
  }

  test("FPL's reason for refusing is passed on", async (t) => {
    const { world, key } = await connected(t);
    world.fpl.rejectWaivers = true;
    const res = await world.post('/waivers/save', { key, claims: [CLAIM] });
    assertRefused(res, 400, 'invalid_claims', /Waivers are locked/);
  });

  test('a 500 is an error even when FPL did save the claims', async (t) => {
    const { world, key } = await connected(t);
    world.fpl.failWrites = true;
    const res = await world.post('/waivers/save', { key, claims: [CLAIM] });
    assertRefused(res, 502, 'upstream', /\(500\)/);
  });

  test('FPL accepting the claims without applying them is an error', async (t) => {
    const { world, key } = await connected(t);
    world.fpl.ignoreSaves = true;
    const res = await world.post('/waivers/save', { key, claims: [CLAIM] });
    assertRefused(res, 502, 'upstream', /do not match/);
  });

  test('refused during free agency', async (t) => {
    const { world, key } = await connected(t, { freeAgency: true });
    assertRefused(await world.post('/waivers/save', { key, claims: [CLAIM] }), 409, 'wrong_mode');
    assert.equal(world.fpl.posts.length, 0);
  });
});

describe('signing a free agent', () => {
  test('sends the swap and returns the new squad', async (t) => {
    const { world, key } = await connected(t, { freeAgency: true });
    const { status, body } = await world.post('/free-agent', { key, ...SIGNING });
    assert.equal(status, 200, body.error);
    assert.equal(body.ok, true);
    assert.deepEqual(world.fpl.posts, [{ path: `/draft/entry/${ENTRY}/free-agency`, body: [SIGNING] }]);
    const squad = body.squad.map((p) => p.element);
    assert.ok(squad.includes(34) && !squad.includes(33), squad.join());
  });

  test('refused while waivers are open', async (t) => {
    const { world, key } = await connected(t);
    assertRefused(await world.post('/free-agent', { key, ...SIGNING }), 409, 'wrong_mode');
    assert.equal(world.fpl.posts.length, 0);
  });

  test('refused after the deadline', async (t) => {
    const { world, key } = await connected(t, { freeAgency: true });
    world.clock.set(DEADLINE);
    assertRefused(await world.post('/free-agent', { key, ...SIGNING }), 409, 'wrong_mode');
    assert.equal(world.fpl.posts.length, 0);
  });

  test('refused for another position', async (t) => {
    const { world, key } = await connected(t, { freeAgency: true });
    const res = await world.post('/free-agent', { key, element_in: 16, element_out: 25 });
    assertRefused(res, 400, 'invalid_claims');
    assert.equal(world.fpl.posts.length, 0);
  });

  test('a player someone else just took is reported as gone', async (t) => {
    const { world, key } = await connected(t, { freeAgency: true });
    world.fpl.takenPlayers = [34];
    assertRefused(await world.post('/free-agent', { key, ...SIGNING }), 400, 'not_available', /P34/);
  });

  test('FPL echoing the signing without applying it is an error', async (t) => {
    const { world, key } = await connected(t, { freeAgency: true });
    world.fpl.ignoreSaves = true;
    const res = await world.post('/free-agent', { key, ...SIGNING });
    assertRefused(res, 502, 'upstream', /does not show the signing/);
  });
});

describe('free agents list', () => {
  const list = (world, leagueId = LEAGUE_ID) => world.get(`/free-agents/${leagueId}`);

  test('lists only unowned players, best season first', async (t) => {
    const world = await createLinkWorld(t);
    const { status, body } = await list(world);
    assert.equal(status, 200);
    assert.deepEqual(body.players.map((p) => p.element), [34, 26, 16, 3]);
    const { form, pos, team_short, full_name } = body.players[0];
    assert.deepEqual({ form, pos, team_short, full_name }, { form: 2.5, pos: 'FWD', team_short: 'ARS', full_name: 'F L34' });
  });

  test('leaves out players who left the league or are not released yet', async (t) => {
    const world = await createLinkWorld(t);
    world.league.elements.find((p) => p.id === 26).status = 'u';
    world.league.locked = [3];
    assert.deepEqual((await list(world)).body.players.map((p) => p.element), [34, 16]);
  });

  test('expected points come from the main game by player code, 0 when unknown', async (t) => {
    const world = await createLinkWorld(t);
    const ep = Object.fromEntries((await list(world)).body.players.map((p) => [p.element, p.ep_next]));
    assert.deepEqual(ep, { 3: 0, 16: 5.5, 26: 0, 34: 0 });
  });

  test('refused for a guest league', async (t) => {
    const world = await createLinkWorld(t);
    assertRefused(await list(world, LEAGUE_ID + 1), 400, 'bad_request');
  });
});
