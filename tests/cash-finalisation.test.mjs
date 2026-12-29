// What the Cash table is settled from in the minutes around FPL finalizing a
// gameweek, through the real route and cache. FPL changes two things, the
// status (current_event_finished) and every manager's points, and nobody knows
// which comes first. The table must never settle early, and one settled from
// old points must correct itself within minutes.
import './helpers/env.mjs';
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

process.env.VERCEL = '1';
const { DRAFT, LEAGUE_ID, startApp } = await import('./helpers/server-app.mjs');

const GAME = `${DRAFT}/game`;
const ALPHA = 101;
const BRAVO = 102;
const CHARLIE = 103;
const MANAGERS = [ALPHA, BRAVO, CHARLIE];
const historyUrl = (id) => `${DRAFT}/entry/${id}/history`;

// December is gameweeks 17 to 19, whose end also settles the half-season pot.
// The last one changes the order, whoever of them it is still missing for.
const BEFORE = { [ALPHA]: [50, 40], [BRAVO]: [30, 30], [CHARLIE]: [20, 20] };
const PARTIAL = { [ALPHA]: 0, [BRAVO]: 0, [CHARLIE]: 0 };
const FINAL = { [ALPHA]: 70, [BRAVO]: 20, [CHARLIE]: 60 };
const RIGHT = [[ALPHA, 160], [CHARLIE, 100], [BRAVO, 80]];

// Histories are kept for 5 minutes, the table made from them for 2 more
const WORST_CASE_SECONDS = 7 * 60;

let copies = 0;

async function december(t) {
  const deadlines = { 17: '2026-12-12', 18: '2026-12-19', 19: '2026-12-26', 20: '2027-01-02' };
  const { request, upstream, clock } = await startApp(t, {
    instance: `cash${++copies}`,
    answers: {
      [`${DRAFT}/league/${LEAGUE_ID}/details`]: {
        league_entries: MANAGERS.map((entry_id) => ({ entry_id, entry_name: `Team ${entry_id}` }))
      },
      [`${DRAFT}/bootstrap-static`]: {
        elements: [],
        teams: [],
        events: { data: Object.entries(deadlines).map(([id, day]) => ({ id: Number(id), deadline_time: `${day}T11:00:00Z` })) }
      }
    }
  });
  clock.set('2026-12-28T20:00:00Z');

  let visitors = 0;
  const world = {
    clock,
    upstream,
    // Every request from another address: the rate limits are not the subject
    get: (route) =>
      request(`/api/league/${LEAGUE_ID}/${route}`, {
        headers: { 'x-forwarded-for': `10.0.${(++visitors >> 8) & 255}.${visitors & 255}` }
      }),
    finish: (finished) => {
      upstream.answers[GAME] = { current_event: 19, current_event_finished: finished };
    },
    score: (points) => {
      for (const id of MANAGERS) {
        upstream.answers[historyUrl(id)] = {
          history: [...BEFORE[id], points[id]].map((p, i) => ({ event: 17 + i, points: p }))
        };
      }
    },
    /** 'open', 'right' or 'wrong': what cash the table would pay out */
    async table() {
      const { status, body } = await world.get('monthly');
      assert.equal(status, 200, body?.error);
      const [month] = body;
      if (month.played_gws < month.total_gws) return 'open';
      const paid = month.entries.map((e) => [e.entry_id, e.total_points]);
      return JSON.stringify(paid) === JSON.stringify(RIGHT) ? 'right' : 'wrong';
    },
    /** Looks at the table every `step` seconds; [[seconds, state]] */
    async watch(seconds, step = 5) {
      const seen = [];
      for (let at = 0; at <= seconds; at += step) {
        seen.push([at, await world.table()]);
        clock.advance({ seconds: step });
      }
      return seen;
    }
  };
  world.finish(false);
  world.score(PARTIAL);
  return world;
}

const lastSeen = (seen, state) => seen.findLast(([, s]) => s === state)?.[0] ?? null;

/** After `first` seconds the table is looked at, then all the time. When was it last wrong? */
async function wrongUntil(world, first) {
  world.clock.advance({ seconds: first });
  const seen = await world.watch(10 * 60);
  const last = lastSeen(seen, 'wrong');
  assert.equal(seen.at(-1)[1], 'right');
  assert.ok(seen.every(([at, state]) => state === (last !== null && at <= last ? 'wrong' : 'right')), 'once right, always right');
  return last === null ? 0 : first + last;
}

// The moment somebody opens the app decides; the last second before the
// histories expire is the worst one
const FIRST_LOOKS = [0, 60, 120, 240, 299];

describe('after FPL finalizes a gameweek', () => {
  test('points first, status second: open until the status, then right at once', async (t) => {
    const world = await december(t);
    const before = await world.watch(4 * 60);
    world.score(FINAL);
    before.push(...(await world.watch(10 * 60)));
    assert.deepEqual([...new Set(before.map(([, s]) => s))], ['open'], 'nothing settles early');

    world.finish(true);
    const after = await world.watch(10 * 60);
    assert.equal(lastSeen(after, 'wrong'), null);
    assert.equal(after.at(-1)[1], 'right');
    const settledAfter = after.find(([, s]) => s === 'right')[0];
    assert.ok(settledAfter <= 150 + 5, `settled after ${settledAfter} s: the table is kept 120 s, the status 30 s`);
  });

  test('status first, points second: a table from old points lasts 7 minutes at most', async (t) => {
    const measured = [];
    for (const first of FIRST_LOOKS) {
      await t.test(`first looked at after ${first} s`, async (t) => {
        const world = await december(t);
        assert.equal(await world.table(), 'open');
        world.finish(true);
        world.clock.advance({ minutes: 10 });
        // Another tab loads the histories a moment before FPL updates them
        assert.equal((await world.get('story')).status, 200);
        world.score(FINAL);
        measured.push(await wrongUntil(world, first));
      });
    }
    const worst = Math.max(...measured);
    assert.ok(worst <= WORST_CASE_SECONDS, `${worst} s`);
    assert.ok(worst > WORST_CASE_SECONDS - 15, `the worst case was not reached: ${worst} s`);
  });

  test('one manager loaded later than the others: the mix lasts 7 minutes at most', async (t) => {
    const measured = [];
    for (const first of FIRST_LOOKS) {
      await t.test(`first looked at after ${first} s`, async (t) => {
        const world = await december(t);
        world.finish(true);
        world.upstream.down.add(historyUrl(CHARLIE));
        assert.equal((await world.get('monthly')).status, 500);
        world.upstream.down.clear();
        world.score(FINAL);
        measured.push(await wrongUntil(world, first));
      });
    }
    const worst = Math.max(...measured);
    assert.ok(worst <= WORST_CASE_SECONDS, `${worst} s`);
    assert.ok(worst > WORST_CASE_SECONDS - 15, `the worst case was not reached: ${worst} s`);
  });

  test('it stays open for as long as FPL says the gameweek is not finished', async (t) => {
    const world = await december(t);
    // Everybody at once, one after the other, and with a failure in between
    world.upstream.down.add(historyUrl(BRAVO));
    assert.equal((await world.get('monthly')).status, 500);
    world.upstream.down.clear();
    world.score({ ...PARTIAL, [ALPHA]: 70 });
    const seen = await world.watch(7 * 60);
    world.score(FINAL);
    seen.push(...(await world.watch(20 * 60)));
    assert.deepEqual([...new Set(seen.map(([, s]) => s))], ['open']);
  });
});

test('the price: at most 12 requests for points an hour per manager, however many visitors', async (t) => {
  const world = await december(t);
  world.finish(true);
  world.score(FINAL);
  for (let i = 0; i < 360; i++) {
    await world.get('monthly');
    world.clock.advance({ seconds: 10 });
  }
  for (const id of MANAGERS) {
    const asked = world.upstream.count(historyUrl(id));
    assert.ok(asked >= 8 && asked <= 12, `${asked} requests`);
  }
  t.diagnostic(`requests per manager in an hour of constant use: ${world.upstream.count(historyUrl(ALPHA))}`);
});
