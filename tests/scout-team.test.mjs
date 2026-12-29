import { importServer } from './helpers/env.mjs';
import {
  FREE_BENCH, FREE_XI, MANAGERS, createScoutWorld, deadlineOf
} from './helpers/scout-world.mjs';
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

const { bestXi } = await importServer('scout-team.js');

const ids = (players) => players.map((p) => p.id);
const BLANKED = { minutes: 0, points: 0 };

function squad(xpByType, totalPoints = () => 0) {
  return Object.entries(xpByType).flatMap(([type, list]) =>
    list.map((xp, i) => {
      const id = Number(type) * 10 + i;
      return { id, element_type: Number(type), xp, total_points: totalPoints(id) };
    })
  );
}

// Small seeded generator (mulberry32), so every run sees the same squads
function randomFrom(seed) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let x = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x;
    return ((x ^ (x >>> 14)) >>> 0) / 2 ** 32;
  };
}

const isLegal = (xi) => {
  const count = (type) => xi.filter((p) => p.element_type === type).length;
  return (
    count(1) === 1 &&
    count(2) >= 3 && count(2) <= 5 &&
    count(3) >= 2 && count(3) <= 5 &&
    count(4) >= 1 && count(4) <= 3
  );
};

// Every way to pick 11, checked one by one
function bestTotalByBruteForce(players) {
  let best = -Infinity;
  const pick = (from, chosen) => {
    if (chosen.length === 11) {
      if (isLegal(chosen)) best = Math.max(best, chosen.reduce((sum, p) => sum + p.xp, 0));
      return;
    }
    for (let i = from; i <= players.length - (11 - chosen.length); i++) pick(i + 1, [...chosen, players[i]]);
  };
  pick(0, []);
  return best;
}

describe('bestXi', () => {
  test('matches a brute force over all 11 player teams on 100 random squads', () => {
    const random = randomFrom(2026);
    const xps = (count) => Array.from({ length: count }, () => Math.floor(random() * 90) / 10);
    for (let round = 0; round < 100; round++) {
      const players = squad({ 1: xps(2), 2: xps(5), 3: xps(5), 4: xps(3) });
      const best = bestXi(players);
      assert.equal(best.xi.length, 11);
      assert.ok(isLegal(best.xi), `illegal formation ${best.formation}`);
      const expected = bestTotalByBruteForce(players);
      assert.ok(Math.abs(best.xp - expected) < 1e-9, `squad ${round}: ${best.xp}, brute force ${expected}`);
    }
  });

  for (const [name, xpByType, formation] of [
    ['strong defenders stop at five', { 1: [4, 4], 2: [9, 9, 9, 9, 9, 9], 3: [5, 5, 1, 1, 1], 4: [6, 6, 6] }, '5-2-3'],
    ['strong midfielders stop at five', { 1: [4, 4], 2: [2, 2, 2, 1, 1], 3: [9, 9, 9, 9, 9, 9], 4: [3, 3, 1] }, '3-5-2'],
    ['strong forwards stop at three', { 1: [4, 4], 2: [3, 3, 3, 3, 1], 3: [2, 2, 2, 1, 1], 4: [9, 9, 9, 9] }, '4-3-3'],
    ['weak forwards still field one', { 1: [4, 4], 2: [6, 6, 6, 6, 6], 3: [5, 5, 5, 5, 5], 4: [0, 0, 0] }, '5-4-1']
  ]) {
    test(`formation limits: ${name}`, () => {
      const best = bestXi(squad(xpByType));
      const count = (type) => best.xi.filter((p) => p.element_type === type).length;
      assert.equal(best.formation, formation);
      assert.equal(`${count(2)}-${count(3)}-${count(4)}`, formation);
    });
  }

  test('the bench is the goalkeeper first, then by expected points', () => {
    const best = bestXi(squad({ 1: [5, 0.1], 2: [6, 6, 6, 2, 1], 3: [8, 8, 8, 8, 3], 4: [7, 7, 7] }));
    assert.equal(best.formation, '3-4-3');
    assert.deepEqual(ids(best.bench), [11, 34, 23, 24]);
  });

  test('ties go to season points, then to the lower id, whatever the input order', () => {
    const players = squad({ 1: [3, 3], 2: [3, 3, 3, 3, 3], 3: [3, 3, 3, 3, 3], 4: [3, 3, 3] }, (id) => (id === 24 ? 80 : 0));
    const expected = bestXi(players);
    assert.equal(expected.xi[1].id, 24, 'most season points first');
    assert.equal(expected.xi[2].id, 20, 'then the lowest id');
    for (const shuffled of [[...players].reverse(), [...players.slice(7), ...players.slice(0, 7)]]) {
      const again = bestXi(shuffled);
      assert.deepEqual(ids(again.xi), ids(expected.xi));
      assert.deepEqual(ids(again.bench), ids(expected.bench));
    }
  });

  test('leaves the input as it was', () => {
    const players = squad({ 1: [1, 2], 2: [1, 2, 3, 4, 5], 3: [1, 2, 3, 4, 5], 4: [1, 2, 3] });
    const before = ids(players);
    bestXi(players);
    assert.deepEqual(ids(players), before);
  });

  test('no team without a goalkeeper, three defenders or eleven players', () => {
    assert.equal(bestXi([]), null);
    assert.equal(bestXi(squad({ 2: [1, 1, 1, 1, 1], 3: [1, 1, 1, 1, 1], 4: [1, 1, 1] })), null);
    assert.equal(bestXi(squad({ 1: [1], 2: [1, 1], 3: [1, 1, 1, 1, 1], 4: [1, 1, 1] })), null);
    assert.equal(bestXi(squad({ 1: [1], 2: [1, 1, 1], 3: [1, 1, 1, 1], 4: [1, 1] })), null);
  });

  test('exactly eleven players leave an empty bench', () => {
    const best = bestXi(squad({ 1: [1], 2: [1, 1, 1], 3: [1, 1, 1, 1], 4: [1, 1, 1] }));
    assert.equal(best.xi.length, 11);
    assert.deepEqual(best.bench, []);
  });
});

describe('the next gameweek', () => {
  test('fields the best free agents and reports the total', async (t) => {
    const world = createScoutWorld(t);
    const { next, stored } = await world.view();
    assert.equal(next.event, 17);
    assert.equal(next.deadline, deadlineOf(17));
    assert.equal(next.formation, '3-4-3');
    assert.deepEqual(ids(next.xi), FREE_XI);
    assert.deepEqual(ids(next.bench), FREE_BENCH);
    assert.equal(next.xp, 64.7);
    assert.deepEqual(next.by_position, [
      { position: 'GK', count: 1, value: 5 },
      { position: 'DEF', count: 3, value: 16.5 },
      { position: 'MID', count: 4, value: 26.2 },
      { position: 'FWD', count: 3, value: 17 }
    ]);
    assert.equal(stored, true);
  });

  test('the squad is 2 goalkeepers, 5 defenders, 5 midfielders and 3 forwards, the best of each', async (t) => {
    const world = createScoutWorld(t);
    for (const id of [3, 16, 26, 34]) world.addPlayer(id, { xp: 0.5 });
    const { next } = await world.view();
    assert.deepEqual(ids([...next.xi, ...next.bench]).sort((a, b) => a - b), [
      1, 2, 11, 12, 13, 14, 15, 21, 22, 23, 24, 25, 31, 32, 33
    ]);
  });

  test('owned players, players who left the league and unreleased ones are not considered', async (t) => {
    const world = createScoutWorld(t);
    world.addPlayer(27, { xp: 20, owner: MANAGERS[0] });
    world.addPlayer(28, { xp: 20, status: 'u' });
    world.addPlayer(29, { xp: 20 });
    world.lockedIds.add(29);
    const { next } = await world.view();
    assert.deepEqual(ids(next.xi), FREE_XI);
  });

  test('a player without expected points counts as zero', async (t) => {
    const world = createScoutWorld(t);
    delete world.xp[1021];
    const { next } = await world.view();
    assert.equal(next.bench.find((p) => p.id === 21).xp, 0);
  });

  test('opponents: home, double gameweek in kickoff order, blank', async (t) => {
    const world = createScoutWorld(t);
    world.fixtures = [
      { event: 17, team_h: 11, team_a: 1, kickoff_time: '2026-12-13T15:00:00Z' },
      { event: 17, team_h: 1, team_a: 12, kickoff_time: '2026-12-12T15:00:00Z' },
      { event: 18, team_h: 21, team_a: 1, kickoff_time: '2026-12-19T15:00:00Z' }
    ];
    const { next } = await world.view();
    const label = (id) => next.xi.find((p) => p.id === id).opponent_label;
    assert.equal(label(1), 'T12 (H), T11 (A)');
    assert.equal(label(11), 'T1 (H)');
    assert.equal(label(21), '-');
  });

  test("the managers' numbers are the best XI of their own squads", async (t) => {
    const world = createScoutWorld(t);
    const own = (owner, base, xpByType) => {
      for (const [type, list] of Object.entries(xpByType)) {
        list.forEach((xp, i) => world.addPlayer(base + Number(type) * 10 + i, { type: Number(type), xp, owner }));
      }
    };
    own(MANAGERS[0], 100, { 1: [4, 3], 2: [5, 5, 5, 5, 5], 3: [6, 6, 1, 1, 1], 4: [7, 7, 7] });
    own(MANAGERS[1], 200, { 1: [2, 1], 2: [2, 2, 2, 1, 1], 3: [9, 9, 9, 9, 9], 4: [3, 3, 1] });

    const { next } = await world.view();
    assert.deepEqual(
      next.managers.map((m) => [m.entry_id, m.formation, m.xp]),
      [[MANAGERS[0], '5-2-3', 62], [MANAGERS[1], '3-5-2', 59]],
      'the third manager has no players and is left out'
    );
    assert.equal(next.league_xp, 60.5);
    assert.equal(next.managers[0].manager, 'Manager 1');
    assert.deepEqual(ids(next.xi), FREE_XI, "the managers' players do not leak into the Scout's pool");
  });

  test('no team when there is no next gameweek or too few free agents', async (t) => {
    const world = createScoutWorld(t);
    world.game.next_event = null;
    assert.equal((await world.view()).next, null);
    world.game.next_event = 17;
    world.ownerOf[1] = world.ownerOf[2] = MANAGERS[0];
    assert.equal((await world.view()).next, null);
  });
});

describe('the snapshot', () => {
  test('stores the squad in playing order with its expected points', async (t) => {
    const world = createScoutWorld(t);
    assert.deepEqual(await world.saveSnapshot(), { event: 17, saved: true });
    const row = world.store()[17];
    assert.equal(row.deadline, deadlineOf(17));
    assert.deepEqual(ids(row.squad), [...FREE_XI, ...FREE_BENCH]);
    assert.deepEqual(row.squad[0], { id: 1, xp: 5 });
  });

  test('looking at the tab saves too, without showing the raw row', async (t) => {
    const world = createScoutWorld(t);
    const { next } = await world.view();
    assert.ok(world.store()[17]);
    assert.ok(!('snapshot' in next));
  });

  test('a second before the deadline saves, at the deadline and later never', async (t) => {
    const world = createScoutWorld(t);
    const deadline = Date.parse(deadlineOf(17));
    world.clock.set(new Date(deadline - 1000).toISOString());
    assert.equal((await world.saveSnapshot()).saved, true);
    const frozen = world.store()[17];

    // The free agents change, but this gameweek is closed
    world.addPlayer(26, { xp: 20 });
    for (const lateMs of [0, 60 * 60 * 1000]) {
      world.clock.set(new Date(deadline + lateMs).toISOString());
      assert.equal((await world.saveSnapshot()).saved, false, `${lateMs} ms after the deadline`);
      await world.view();
      assert.deepEqual(world.store()[17], frozen);
    }
  });

  test('an unchanged squad is written at most every five minutes, a changed one at once', async (t) => {
    const world = createScoutWorld(t);
    const save = async () => (await world.saveSnapshot()).saved;
    assert.equal(await save(), true);
    world.clock.advance({ minutes: 4 });
    assert.equal(await save(), false);
    world.clock.advance({ minutes: 1 });
    assert.equal(await save(), true);
    world.ownerOf[21] = MANAGERS[0];
    assert.equal(await save(), true);
    assert.ok(!ids(world.store()[17].squad).includes(21));
  });

  test('nothing to save without a next gameweek', async (t) => {
    const world = createScoutWorld(t);
    world.game.next_event = null;
    assert.deepEqual(await world.saveSnapshot(), { event: null, saved: false });
    assert.deepEqual(world.store(), {});
  });
});

describe('scoring a frozen squad', () => {
  async function scored(t, gameweek, edit = () => {}) {
    const world = createScoutWorld(t);
    await world.freeze(17);
    world.startGameweek(17, gameweek);
    edit(world);
    const view = await world.view();
    assert.equal(view.history_error, false);
    const [week] = view.history;
    const player = (id) => [...week.xi, ...week.bench].find((p) => p.id === id);
    return { world, view, week, player };
  }

  test('eleven who all played: their points, no substitutions', async (t) => {
    const { week } = await scored(t, { played: { 21: { points: 12 }, 2: { points: 15 } } });
    assert.equal(week.event, 17);
    assert.equal(week.points, 10 * 2 + 12, 'bench points do not count');
    assert.equal(week.xp, 64.7);
    assert.equal(week.formation, '3-4-3');
    assert.deepEqual(ids(week.xi), FREE_XI);
    assert.deepEqual(ids(week.bench), FREE_BENCH);
    assert.ok([...week.xi, ...week.bench].every((p) => !p.came_on && !p.subbed_off && p.fixtures_finished));
  });

  test('it scores the squad saved then, not the free agents of today', async (t) => {
    const { week } = await scored(t, {}, (world) => {
      world.ownerOf[21] = MANAGERS[0];
      world.addPlayer(26, { xp: 20 });
    });
    assert.deepEqual(ids(week.xi), FREE_XI);
  });

  test('substitutes come on in bench order and the formation follows', async (t) => {
    const { week, player } = await scored(t, {
      played: { 33: BLANKED, 25: { points: 5 }, 14: { points: 9 } }
    });
    assert.equal(week.formation, '3-5-2', 'midfielder 25 is ahead of defender 14 on the bench');
    assert.equal(week.points, 10 * 2 + 5);
    assert.equal(player(25).came_on, true);
    assert.equal(player(33).subbed_off, true);
    assert.equal(player(14).came_on, false);
    assert.deepEqual(ids(week.bench), [2, 14, 15, 33]);
    assert.deepEqual(week.by_position.map((p) => p.count), [1, 3, 5, 2]);
  });

  test('a substitute who would break the formation is passed over', async (t) => {
    // Three defenders is the minimum: midfielder 25 cannot replace one
    const { week, player } = await scored(t, {
      played: { 11: BLANKED, 25: { points: 9 }, 14: { points: 4 } }
    });
    assert.equal(week.formation, '3-4-3');
    assert.equal(player(14).came_on, true);
    assert.equal(player(25).came_on, false);
    assert.equal(week.points, 10 * 2 + 4);
  });

  test('only the substitute goalkeeper replaces the goalkeeper', async (t) => {
    const { week, player } = await scored(t, { played: { 1: BLANKED, 2: { points: 7 } } });
    assert.equal(player(2).came_on, true);
    assert.equal(week.xi[0].id, 2);
    assert.equal(week.points, 10 * 2 + 7);
  });

  test('a substitute who did not play is skipped', async (t) => {
    const { player } = await scored(t, { played: { 33: BLANKED, 25: BLANKED, 14: { points: 3 } } });
    assert.equal(player(25).came_on, false);
    assert.equal(player(14).came_on, true);
  });

  test('nobody is replaced while his match is still to be played', async (t) => {
    const { week, player } = await scored(t, { played: { 33: BLANKED }, unfinished: [33] });
    assert.equal(player(33).fixtures_finished, false);
    assert.equal(player(33).subbed_off, false);
    assert.equal(week.formation, '3-4-3');
  });

  test('in a double gameweek both matches must be over', async (t) => {
    const pending = { event: 17, team_h: 600, team_a: 33, finished_provisional: false };
    for (const addTo of ['push', 'unshift']) {
      const { player } = await scored(t, { played: { 33: BLANKED } }, (world) => {
        world.fixtures[addTo](pending);
      });
      assert.equal(player(33).fixtures_finished, false, `${addTo}: fixtures_finished`);
      assert.equal(player(33).subbed_off, false, `${addTo}: subbed_off`);
    }
  });

  test('a player whose club has no fixture is replaced', async (t) => {
    const { player } = await scored(t, { played: { 33: BLANKED }, blank: [33] });
    assert.equal(player(33).fixtures_finished, true);
    assert.equal(player(33).subbed_off, true);
  });

  test('rank and league average against the managers', async (t) => {
    const { week } = await scored(t, { managers: [60, 22, 15] });
    assert.equal(week.points, 22);
    assert.equal(week.rank, 2, 'level with the second manager shares the better place');
    assert.equal(week.league_points, 32.3);
    assert.deepEqual(week.managers.map((m) => m.points), [60, 22, 15]);
  });

  test('no manager points yet: no average, first place', async (t) => {
    const { week } = await scored(t, {});
    assert.equal(week.league_points, null);
    assert.equal(week.rank, 1);
  });

  test('live until FPL has finished the gameweek', async (t) => {
    const { world, view, week } = await scored(t, { managers: [60, 22, 15] });
    assert.equal(week.state, 'live');
    assert.equal(view.season, null, 'a live gameweek is not in the season table');
    world.game.current_event_finished = true;
    const after = await world.view();
    assert.equal(after.history[0].state, 'done');
    assert.deepEqual(after.season.events, [17]);
  });

  test('the squad for the coming gameweek is not in the history', async (t) => {
    const { world, view } = await scored(t, {});
    assert.deepEqual(Object.keys(world.store()), ['17', '18']);
    assert.deepEqual(view.history.map((w) => w.event), [17]);
  });

  test('live data down: the next team is still there and the error is flagged', async (t) => {
    const world = createScoutWorld(t);
    await world.freeze(17);
    world.startGameweek(17);
    world.liveDown = true;
    const view = await world.view();
    assert.equal(view.history_error, true);
    assert.deepEqual(view.history, []);
    assert.equal(view.next.event, 18);
  });

  describe('a starter FPL no longer lists', () => {
    const delist = (...gone) => (world) => {
      for (const id of gone) delete world.players[id];
    };
    const asLegalXi = (week) => {
      const type = { GK: 1, DEF: 2, MID: 3, FWD: 4 };
      return week.xi.length === 11 && isLegal(week.xi.map((p) => ({ element_type: type[p.position] })));
    };

    test('is replaced like one who did not play', async (t) => {
      const { week, player } = await scored(t, { played: { 25: { points: 9 }, 14: { points: 4 } } }, delist(11));
      assert.ok(asLegalXi(week));
      assert.deepEqual([week.formation, week.points], ['3-4-3', 10 * 2 + 4], 'midfielder 25 would leave two defenders');
      assert.equal(player(14).came_on, true);
      const gone = week.bench.find((p) => p.id === 11);
      assert.deepEqual([gone.subbed_off, gone.position, gone.points, gone.minutes], [true, 'DEF', 0, 0]);
      assert.equal(week.xp, 64.7, 'what was expected of the frozen XI does not change');
    });

    test('does not stand in the way of another substitution', async (t) => {
      // Counted out of the team he would leave two defenders, and midfielder
      // 25 could not come on for midfielder 21
      const { week, player } = await scored(t, {
        played: { 21: BLANKED, 25: { points: 10 }, 14: BLANKED, 15: BLANKED }
      }, delist(11));
      assert.equal(player(25).came_on, true);
      assert.equal(player(21).subbed_off, true);
      assert.ok(asLegalXi(week));
      assert.equal(week.points, 9 * 2 + 10);
      assert.equal(player(11).subbed_off, false, 'nobody fits for him');
    });

    for (const [who, id, position] of [['goalkeeper', 1, 'GK'], ['midfielder', 21, 'MID'], ['last forward', 33, 'FWD'], ['first defender', 11, 'DEF'], ['last defender', 13, 'DEF']]) {
      test(`${who}: his position follows from the rest of the squad`, async (t) => {
        const { week, player } = await scored(t, {}, delist(id));
        assert.ok(asLegalXi(week));
        assert.equal(player(id).position, position);
        assert.equal(player(id).subbed_off, true);
        assert.equal(week.points, 22);
      });
    }

    test('several at once, on the bench too', async (t) => {
      const { week, player } = await scored(t, {}, delist(13, 21, 2, 33));
      assert.ok(asLegalXi(week));
      assert.deepEqual([13, 21, 2, 33].map((id) => player(id).position), ['DEF', 'MID', 'GK', 'FWD']);
      assert.equal(week.xi.length + week.bench.length, 15);
      // 24 stands behind midfielders, so it is not he who was the defender
      const { player: of } = await scored(t, {}, delist(24, 14));
      assert.deepEqual([24, 14].map((id) => of(id).position), ['MID', 'DEF']);
      // 13 and 21 from the XI and 14 from the bench can be read two ways
      const { week: other } = await scored(t, {}, delist(13, 21, 14));
      assert.ok(asLegalXi(other));
    });
  });
});

describe('the season table', () => {
  async function playedSeason(t) {
    const world = createScoutWorld(t);
    // The Scout scores 22 every week
    for (const [gw, managers] of [[15, [30, 22, 10]], [16, [25, 20, 22]], [17, [90, 90, 90]]]) {
      await world.freeze(gw);
      world.startGameweek(gw, { managers });
    }
    return world;
  }

  test('adds up settled gameweeks only, newest week first', async (t) => {
    const view = await (await playedSeason(t)).view();
    assert.deepEqual(view.history.map((w) => [w.event, w.state]), [[17, 'live'], [16, 'done'], [15, 'done']]);
    assert.deepEqual(view.season.events, [15, 16]);
    assert.equal(view.season.scout_points, 44);
    const row = ({ points, won, lost, drawn, diff }) => ({ points, won, lost, drawn, diff });
    assert.deepEqual(view.season.managers.map(row), [
      { points: 55, won: 2, lost: 0, drawn: 0, diff: 11 },
      { points: 42, won: 0, lost: 1, drawn: 1, diff: -2 },
      { points: 32, won: 0, lost: 1, drawn: 1, diff: -12 }
    ]);
  });

  test('a gameweek without a saved squad is left out', async (t) => {
    const world = createScoutWorld(t);
    world.startGameweek(15, { managers: [50, 50, 50] });
    await world.freeze(16);
    world.startGameweek(16, { managers: [30, 20, 10], finished: true });
    const { season } = await world.view();
    assert.deepEqual(season.events, [16]);
    assert.equal(season.managers[0].points, 30);
  });

  test('a manager who joined later is measured only over the weeks he has a score for', async (t) => {
    const world = createScoutWorld(t);
    // The Scout scores 22 every week
    for (const [gw, managers] of [[15, [30, 20, null]], [16, [25, 20, 24]]]) {
      await world.freeze(gw);
      world.startGameweek(gw, { managers, finished: true });
    }
    const { history, season } = await world.view();
    const [week16, week15] = history;
    assert.deepEqual(week15.managers.map((m) => [m.entry_id, m.points]), [[MANAGERS[0], 30], [MANAGERS[1], 20]]);
    assert.deepEqual([week15.league_points, week15.rank], [25, 2], 'the average of the two who played');
    assert.deepEqual([week16.league_points, week16.rank], [23, 3]);
    const { points, won, lost, drawn, diff } = season.managers[2];
    assert.deepEqual({ points, won, lost, drawn, diff }, { points: 24, won: 1, lost: 0, drawn: 0, diff: 2 });
  });

  test('a manager whose history cannot be loaded is left out, and the view says something is missing', async (t) => {
    const world = await playedSeason(t);
    world.historyDown.add(MANAGERS[0]);
    const view = await world.view();
    assert.equal(view.history_error, true);
    assert.deepEqual(view.season.managers.map((m) => [m.entry_id, m.points]), [[MANAGERS[1], 42], [MANAGERS[2], 32]]);
    assert.equal(view.history.length, 3, 'the weeks of the Scout team are still there');

    world.historyDown.clear();
    const complete = await world.view();
    assert.equal(complete.history_error, false);
    assert.equal(complete.season.managers.length, 3);
  });
});
