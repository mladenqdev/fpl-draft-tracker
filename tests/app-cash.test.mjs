import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { ANA, BORIS, CECA, STANDINGS, monthlyData } from './helpers/app-fixtures.mjs';
import { loadApp, plain } from './helpers/app.mjs';

// Real money is paid from these numbers. The rules are in FEATURES.md, "Cash
// column"; the amounts are written out here on purpose, so that a changed
// constant fails a test.

const cashFor = (t, months, fields = {}) =>
  plain(loadApp(t).app({ monthlyData: months, ...fields }).computeSeasonCash());

/** Ana always first, Ceca always last */
const steady = (id) => 60 - id + 100;

/** The big pots alone: every month is still open, only gameweeks are settled */
const potsOnly = (months) => months.map((m) => ({ ...m, total_gws: 99 }));

const total = (cash) => Object.values(cash).reduce((sum, amount) => sum + amount, 0);

describe('the agreed amounts', () => {
  test('a month pays 3500, -1500 and -2000 by rank', (t) => {
    const app = loadApp(t).app();
    const month = { month_key: '2026-09' };
    assert.deepEqual([1, 2, 3].map((rank) => app.monthCash(month, { entry_id: ANA, rank })), [3500, -1500, -2000]);
  });

  test('both sets of amounts add up to nothing', (t) => {
    const { CASH_BY_RANK, BIG_CASH_BY_RANK } = loadApp(t);
    assert.equal(total(CASH_BY_RANK), 0);
    assert.deepEqual(plain(BIG_CASH_BY_RANK), { 1: 20000, 2: -8000, 3: -12000 });
    assert.equal(total(BIG_CASH_BY_RANK), 0);
  });

  test('a full season is ten months and two big pots', (t) => {
    const cash = cashFor(t, monthlyData({ points: steady, finalised: 38 }));
    assert.deepEqual(cash, {
      [ANA]: 10 * 3500 + 2 * 20000,
      [BORIS]: 10 * -1500 + 2 * -8000,
      [CECA]: 10 * -2000 + 2 * -12000
    });
  });

  test('the money always adds up to nothing, whatever the results', (t) => {
    const world = loadApp(t);
    // A fixed scramble, so ranks change from week to week and ties happen
    const points = (id, gw) => (id * 7 + gw * gw * 13 + id * gw * 5) % 9;
    for (let finalised = 1; finalised <= 38; finalised++) {
      const app = world.app({ monthlyData: monthlyData({ points, finalised, live: finalised < 38 }) });
      assert.equal(total(plain(app.computeSeasonCash())), 0, `after gameweek ${finalised}`);
    }
  });
});

describe('when a month settles', () => {
  test('nothing is paid before the first month is over', (t) => {
    assert.deepEqual(cashFor(t, monthlyData({ points: steady, finalised: 1 })), {});
  });

  test('a month with its last gameweek still being played is not paid', (t) => {
    assert.deepEqual(cashFor(t, monthlyData({ points: steady, finalised: 1, live: true })), {});
  });

  test('a month is paid as soon as its last gameweek is final', (t) => {
    assert.deepEqual(cashFor(t, monthlyData({ points: steady, finalised: 2 })), {
      [ANA]: 3500,
      [BORIS]: -1500,
      [CECA]: -2000
    });
  });

  test('an unfinished month does not hold back the finished ones', (t) => {
    // August and September are over, October has one gameweek of four
    const cash = cashFor(t, monthlyData({ points: steady, finalised: 6 }));
    assert.equal(cash[ANA], 7000);
  });

  test('a month without a known number of gameweeks is never paid', (t) => {
    const [august] = monthlyData({ points: steady, finalised: 2 });
    assert.deepEqual(cashFor(t, [{ ...august, total_gws: 0, played_gws: 0 }]), {});
    assert.deepEqual(cashFor(t, [{ ...august, total_gws: undefined, played_gws: undefined }]), {});
  });

  test('the rank decides, not the order of the list', (t) => {
    const [august] = monthlyData({ points: steady, finalised: 2 });
    const cash = cashFor(t, [{ ...august, entries: [...august.entries].reverse() }]);
    assert.deepEqual(cash, { [ANA]: 3500, [BORIS]: -1500, [CECA]: -2000 });
  });
});

describe('the halfway pot, after gameweek 19', () => {
  const pots = (t, options) => cashFor(t, potsOnly(monthlyData(options)));

  test('is not paid after gameweek 18', (t) => {
    assert.deepEqual(pots(t, { points: steady, finalised: 18 }), {});
  });

  test('is not paid while gameweek 19 is being played', (t) => {
    assert.deepEqual(pots(t, { points: steady, finalised: 18, live: true }), {});
  });

  test('is paid once gameweek 19 is final, although its month goes on', (t) => {
    const months = monthlyData({ points: steady, finalised: 19 });
    assert.ok(months.at(-1).played_gws < months.at(-1).total_gws);
    assert.deepEqual(pots(t, { points: steady, finalised: 19 }), { [ANA]: 20000, [BORIS]: -8000, [CECA]: -12000 });
  });

  test('ranks by the points of gameweeks 1 to 19 together', (t) => {
    // Ceca wins only one gameweek, by more than she lost in all the others
    const points = (id, gw) => (id === CECA ? (gw === 4 ? 500 : 0) : id === BORIS ? 20 : 10);
    assert.deepEqual(pots(t, { points, finalised: 19 }), { [CECA]: 20000, [BORIS]: -8000, [ANA]: -12000 });
  });

  test('does not move when later gameweeks change the table', (t) => {
    const points = (id, gw) => (gw <= 19 ? steady(id) : id === CECA ? 900 : 0);
    assert.deepEqual(pots(t, { points, finalised: 37 }), { [ANA]: 20000, [BORIS]: -8000, [CECA]: -12000 });
  });
});

describe('the final pot, after gameweek 38', () => {
  test('is not paid while gameweek 38 is being played', (t) => {
    const cash = cashFor(t, potsOnly(monthlyData({ points: steady, finalised: 37, live: true })));
    assert.equal(cash[ANA], 20000);
  });

  test('is the table of the whole season, not of its second half', (t) => {
    // Ceca wins the second half, but Ana's lead from the first is bigger
    const points = (id, gw) => {
      if (gw <= 19) return id === ANA ? 50 : id === BORIS ? 20 : 10;
      return id === CECA ? 30 : 10;
    };
    const cash = cashFor(t, potsOnly(monthlyData({ points, finalised: 38 })));
    // Season: Ana 1140, Ceca 760, Boris 570
    assert.deepEqual(cash, { [ANA]: 40000, [BORIS]: -8000 - 12000, [CECA]: -12000 - 8000 });
  });
});

describe('ties for a big pot', () => {
  const halfway = (t, points) => cashFor(t, potsOnly(monthlyData({ points, finalised: 19 })));

  test('go to the better gameweek 19', (t) => {
    const points = (id, gw) => {
      if (id === CECA) return 0;
      if (gw === 1) return id === ANA ? 40 : 30;
      if (gw === 19) return id === ANA ? 30 : 40;
      return 20;
    };
    assert.deepEqual(halfway(t, points), { [BORIS]: 20000, [ANA]: -8000, [CECA]: -12000 });
  });

  test('that are level in gameweek 19 too go to the better gameweek 18', (t) => {
    const points = (id, gw) => {
      if (id === CECA) return 0;
      if (gw === 17) return id === ANA ? 40 : 30;
      if (gw === 18) return id === ANA ? 30 : 40;
      return 20;
    };
    assert.deepEqual(halfway(t, points), { [BORIS]: 20000, [ANA]: -8000, [CECA]: -12000 });
  });

  test('ignore gameweeks after the period', (t) => {
    const points = (id, gw) => {
      if (id === CECA) return 0;
      if (gw === 18) return id === ANA ? 30 : 40;
      if (gw === 19) return id === ANA ? 40 : 30;
      if (gw === 20) return id === ANA ? 0 : 99;
      return 20;
    };
    const cash = cashFor(t, potsOnly(monthlyData({ points, finalised: 20 })));
    assert.deepEqual(cash, { [ANA]: 20000, [BORIS]: -8000, [CECA]: -12000 });
  });

  test('in every single gameweek still pay each place once', (t) => {
    const cash = halfway(t, () => 40);
    assert.deepEqual(Object.values(cash).sort((a, b) => a - b), [-12000, -8000, 20000]);
  });

  test('for the final pot are broken from gameweek 38 backwards', (t) => {
    const points = (id, gw) => {
      if (id === CECA) return 0;
      // Boris leads by one at halfway and wins gameweek 20, Ana catches up in
      // gameweek 21 and wins the last one
      const boris = { 5: 21, 20: 40, 38: 30 };
      const ana = { 20: 30, 21: 21, 38: 40 };
      return (id === ANA ? ana : boris)[gw] ?? 20;
    };
    const cash = cashFor(t, potsOnly(monthlyData({ points, finalised: 38 })));
    assert.deepEqual(cash, { [ANA]: -8000 + 20000, [BORIS]: 20000 - 8000, [CECA]: 2 * -12000 });
  });
});

describe('months settled by hand', () => {
  const october = (overrides) => {
    const ids = Object.keys(overrides['2026-10']).map(Number);
    return {
      month_key: '2026-10',
      total_gws: 4,
      played_gws: 4,
      entries: ids.map((entry_id, i) => ({ entry_id, rank: i + 1, gameweeks: [] }))
    };
  };

  test('October 2026 pays the agreed split: 1000, 1000 and -2000', (t) => {
    const world = loadApp(t);
    const month = october(world.MONTH_CASH_OVERRIDES);
    const cash = plain(world.app({ monthlyData: [month] }).computeSeasonCash());
    assert.deepEqual(cash, plain(world.MONTH_CASH_OVERRIDES['2026-10']));
    assert.deepEqual(Object.values(cash).sort((a, b) => a - b), [-2000, 1000, 1000]);
  });

  test('October 2026 is the only one', (t) => {
    assert.deepEqual(Object.keys(loadApp(t).MONTH_CASH_OVERRIDES), ['2026-10']);
  });

  test('the split does not apply to other months or to a guest league', (t) => {
    const world = loadApp(t);
    const month = october(world.MONTH_CASH_OVERRIDES);
    const byRank = [3500, -1500, -2000];
    const paid = (app, m) => m.entries.map((e) => app.monthCash(m, e));
    assert.deepEqual(paid(world.app(), { ...month, month_key: '2027-10' }), byRank);
    assert.deepEqual(paid(world.app({ isHomeLeague: false }), month), byRank);
  });

  test('a manager who is not part of the split is paid by rank', (t) => {
    const app = loadApp(t).app();
    assert.equal(app.monthCash({ month_key: '2026-10' }, { entry_id: ANA, rank: 1 }), 3500);
  });
});

describe('unusual data', () => {
  test('a fourth manager gets nothing and does not break the others', (t) => {
    const ids = [ANA, BORIS, CECA, 104];
    const cash = cashFor(t, monthlyData({ points: steady, finalised: 19, ids }));
    // Five finished months and the halfway pot
    assert.deepEqual(cash, {
      [ANA]: 5 * 3500 + 20000,
      [BORIS]: 5 * -1500 - 8000,
      [CECA]: 5 * -2000 - 12000,
      104: 0
    });
  });

  test('no monthly points means no cash, not an error', (t) => {
    assert.deepEqual(cashFor(t, null), {});
    assert.deepEqual(cashFor(t, []), {});
  });

  test('entries without a gameweek list are paid for the month but settle no pot', (t) => {
    const months = monthlyData({ points: steady, finalised: 19 }).map((m) => ({
      ...m,
      entries: m.entries.map(({ gameweeks, ...entry }) => entry)
    }));
    assert.equal(cashFor(t, months)[ANA], 5 * 3500);
  });

  test('a gameweek one manager has no points for counts as zero', (t) => {
    const months = potsOnly(monthlyData({ points: steady, finalised: 19 }));
    for (const month of months) {
      for (const entry of month.entries) if (entry.entry_id === ANA) entry.gameweeks = entry.gameweeks.slice(0, 1);
    }
    assert.deepEqual(cashFor(t, months), { [BORIS]: 20000, [CECA]: -8000, [ANA]: -12000 });
  });

  test('computing twice gives the same result and leaves the data alone', (t) => {
    const months = monthlyData({ points: steady, finalised: 38 });
    const before = structuredClone(months);
    const app = loadApp(t).app({ monthlyData: months });
    assert.deepEqual(plain(app.computeSeasonCash()), plain(app.computeSeasonCash()));
    assert.deepEqual(months, before);
  });
});

describe('what the tables show', () => {
  const rows = (world, selector) => world.$$(selector).map((row) => row.elements.map((cell) => cell.text));

  test('the season table lists each manager with the cash so far', (t) => {
    const world = loadApp(t);
    const app = world.app({ standingsData: STANDINGS, monthlyData: monthlyData({ points: steady, finalised: 2 }) });
    app.renderStandings();
    assert.deepEqual(rows(world, '#standingsBody tr'), [
      ['1 ▲', 'Alpha', 'Ana One', '61', '903', '+3.500'],
      ['2 ▼', 'Bravo', 'Boris Two', '44', '880', '−1.500'],
      ['3 –', 'Charlie', 'Ceca Three', '39', '812', '−2.000']
    ]);
    const tones = world.$$('#standingsBody .cash-cell').map((cell) => cell.classList.names[1]);
    assert.deepEqual(tones, ['pos', 'neg', 'neg']);
  });

  test('without monthly points the season table still shows, with a dash for cash', (t) => {
    const world = loadApp(t);
    world.app({ standingsData: STANDINGS, monthlyData: null }).renderStandings();
    assert.deepEqual(rows(world, '#standingsBody tr').map((row) => row[5]), ['–', '–', '–']);
  });

  test('without standings the season table says so', (t) => {
    const world = loadApp(t);
    world.app({ standingsData: [] }).renderStandings();
    assert.equal(world.$('#standingsBody').text, 'No standings data available');
  });

  test('the monthly tab lists the newest month first and pays only finished ones', (t) => {
    const world = loadApp(t);
    world.app({ monthlyData: monthlyData({ points: steady, finalised: 3 }) }).renderMonthly();
    const cards = world.$$('.monthly-card').map((card) => ({
      name: card.querySelector('h3').text,
      gameweeks: card.querySelector('.gws-summary').text,
      winner: card.querySelector('.winner-badge').text,
      cash: card.querySelectorAll('.cash-cell').map((cell) => cell.text)
    }));
    assert.deepEqual(cards, [
      { name: '2026-09', gameweeks: '1/3 GWs', winner: 'Alpha', cash: ['–', '–', '–'] },
      { name: '2026-08', gameweeks: '2/2 GWs', winner: 'Alpha', cash: ['+3.500', '−1.500', '−2.000'] }
    ]);
    assert.deepEqual(rows(world, '.monthly-table tbody tr')[3], ['1', 'Alpha', 'Ana One', '118', '+3.500']);
  });

  test('when the points cannot be loaded the monthly tab explains why there is no cash', (t) => {
    const world = loadApp(t);
    world.app({ monthlyData: null, monthlyError: 'FPL is updating.' }).renderMonthly();
    assert.equal(world.$('#monthlyContainer').text, 'FPL is updating. Cash is hidden until the points load. Try again');
  });

  test('a guest league has no cash, so there is no word of it', (t) => {
    const world = loadApp(t);
    world.app({ monthlyData: null, monthlyError: 'FPL is updating.', isHomeLeague: false }).renderMonthly();
    assert.equal(world.$('#monthlyContainer').text, 'FPL is updating. Try again');
  });

  test('an empty season says so on the monthly tab', (t) => {
    const world = loadApp(t);
    world.app({ monthlyData: [] }).renderMonthly();
    assert.equal(world.$('#monthlyContainer').text, 'No monthly data available');
  });
});
