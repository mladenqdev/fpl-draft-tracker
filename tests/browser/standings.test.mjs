import { browserTest } from '../helpers/browser-app.mjs';
import { GUEST } from '../fixtures/browser/league.mjs';
import assert from 'node:assert/strict';

const chartLabel = (page) => page.evaluate(() => document.querySelector('#raceCard .race-chart').getAttribute('aria-label'));
const pressed = (page, selector) =>
  page.evaluate((sel) => [...document.querySelectorAll(`${sel}[aria-pressed="true"]`)].map((b) => b.textContent.trim().replace(/\s+/g, ' ')), selector);

// Cash by hand, from the months further down: 3500 / -1500 / -2000 by place,
// August to November; December is not over, the mid-season payout is at GW19
browserTest('the season table has totals and the cash of the finished months', async ({ open }) => {
  const page = await open();
  await page.waitFor(() => document.querySelectorAll('#standingsBody tr').length === 3);
  const column = (selector) => page.texts(`#standingsBody ${selector}`);
  assert.deepEqual(await column('.rank-number'), ['1', '2', '3']);
  assert.deepEqual(await column('.team-name'), ['Offside Again', 'The Unstoppable Wanderers', 'Nightjar FC']);
  assert.deepEqual(await column('.total-points'), ['806', '790', '778']);
  assert.deepEqual(await column('.cash-cell'), ['+3.500', '−6.500', '+3.000']);
});

browserTest('months are listed newest first, with cash only for finished ones', async ({ open }) => {
  const page = await open({ hash: '#standings/monthly' });
  await page.see('.monthly-card');
  const months = await page.evaluate(() =>
    [...document.querySelectorAll('.monthly-card')].map((card) =>
      [
        card.querySelector('h3').textContent,
        card.querySelector('.gws-summary').textContent,
        ...[...card.querySelectorAll('tbody tr')].map((row) =>
          ['td:nth-child(2)', '.monthly-points', '.cash-cell'].map((sel) => row.querySelector(sel).textContent.trim()).join(' ')
        )
      ].join(' | ')
    )
  );
  assert.deepEqual(months, [
    'December 2026 | 2/4 GWs | Nightjar FC 77 – | Offside Again 74 – | The Unstoppable Wanderers 73 –',
    'November 2026 | 4/4 GWs | Offside Again 187 +3.500 | The Unstoppable Wanderers 185 −1.500 | Nightjar FC 148 −2.000',
    'October 2026 | 5/5 GWs | Nightjar FC 258 +3.500 | The Unstoppable Wanderers 252 −1.500 | Offside Again 251 −2.000',
    // Level on points: the last gameweek decides
    'September 2026 | 4/4 GWs | Offside Again 199 +3.500 | The Unstoppable Wanderers 199 −1.500 | Nightjar FC 174 −2.000',
    'August 2026 | 2/2 GWs | Nightjar FC 121 +3.500 | Offside Again 95 −1.500 | The Unstoppable Wanderers 81 −2.000'
  ]);
});

browserTest('without every manager’s points no cash is shown and Monthly says why', async ({ open, world }) => {
  world.down.add('/entry/3002/history');
  const page = await open();
  await page.waitFor(() => document.querySelectorAll('#standingsBody tr').length === 3);
  assert.deepEqual(await page.texts('#standingsBody .cash-cell'), ['n/a', 'n/a', 'n/a']);
  assert.deepEqual(await page.texts('#standingsBody .total-points'), ['806', '790', '778']);
  await page.see('#cashNotice', 'Cash is unavailable: the monthly points did not load.');
  assert.deepEqual(await page.overflow(), []);
  await page.tap('.sub-tab[data-subtab="monthly"]');
  await page.see('.error-state', "Could not load every manager's points from FPL. Try again in a minute. Cash is hidden until the points load.");
  assert.equal(await page.count('.monthly-card'), 0);
  assert.deepEqual(await page.overflow(), []);

  world.down.delete('/entry/3002/history');
  await page.tap('#monthlyContainer .load-error button');
  await page.see('.monthly-card');
  await page.tap('.sub-tab[data-subtab="season"]');
  assert.deepEqual(await page.texts('#standingsBody .cash-cell'), ['+3.500', '−6.500', '+3.000']);
  assert.equal(await page.isVisible('#cashNotice'), false);
});

browserTest('the cash can be asked for again under the season table', async ({ open, world }) => {
  world.down.add('/entry/3002/history');
  const page = await open({ width: 320 });
  await page.see('#cashNotice');
  assert.deepEqual(await page.overflow(), []);
  world.down.delete('/entry/3002/history');
  await page.tap('#cashNotice button');
  await page.see('#standingsBody .cash-cell', '+3.500');
  await page.gone('#cashNotice');
});

browserTest('another league hears nothing about cash when its months fail', async ({ open }) => {
  const page = await open({ league: GUEST.id, stubs: { [`/api/league/${GUEST.id}/monthly`]: () => ({ status: 500, json: { error: 'down' } }) } });
  await page.see('#standingsBody .total-points');
  assert.equal(await page.isVisible('#cashNotice'), false);
});

browserTest('the race chart switches between points behind and places', async ({ open }) => {
  const page = await open();
  await page.see('#raceCard .race-chart');
  assert.deepEqual(await pressed(page, '#raceCard .race-toggle-btn'), ['Behind the leader']);
  assert.equal(
    await chartLabel(page),
    'Points behind the leader after GW17. Offside Again: leader, The Unstoppable Wanderers: -16 pts, Nightjar FC: -28 pts'
  );
  await page.tap('#raceCard .race-toggle-btn', 'Place');
  assert.deepEqual(await pressed(page, '#raceCard .race-toggle-btn'), ['Place']);
  assert.equal(
    await chartLabel(page),
    'Place in the table after GW17. Offside Again: 1st, The Unstoppable Wanderers: 2nd, Nightjar FC: 3rd'
  );
});

browserTest('a team’s chip highlights its line; the default team starts highlighted', async ({ open }) => {
  const page = await open({ storage: { fpl_default_team: '3001' } });
  await page.see('#raceCard .race-chart');
  const hero = () => page.texts('#raceCard .race-badge-text.hero');
  assert.deepEqual(await hero(), ['IK']);
  await page.tap('#raceCard .race-chip', 'The Unstoppable Wanderers');
  assert.deepEqual(await hero(), ['BF']);
  assert.deepEqual(await pressed(page, '#raceCard .race-chip'), ['BF The Unstoppable Wanderers']);
});

browserTest('tapping the chart shows that gameweek, tapping elsewhere hides it', async ({ open }) => {
  const page = await open();
  await page.see('#raceCard .race-chart');
  await page.tap('#raceCard .race-svg');
  await page.see('.race-tooltip', 'GW8');
  assert.match((await page.texts('.race-tooltip-row.hero'))[0], /^Offside Again : -13 pts$/);
  assert.equal(await page.count('.race-tooltip-row'), 3);
  await page.tap('#raceCard h3');
  await page.gone('.race-tooltip');
});

browserTest('the records under the chart', async ({ open }) => {
  const page = await open();
  await page.see('.record-card');
  assert.deepEqual(await page.texts('#raceRecordsCard .record-value'), ['68 pts', '27 pts', 'Ines: 12', '2 in a row', '28 pts', '258 pts']);
});

browserTest('a race that fails to load leaves the table alone', async ({ open }) => {
  const page = await open({ hash: '#standings/monthly' });
  let down = true;
  page.stub('/api/league/4242/story', () => down && { status: 500, json: { error: 'FPL is updating' } });
  await page.tap('.sub-tab[data-subtab="season"]');
  await page.see('#raceCard .error-state', 'Failed to load season race: FPL is updating');
  assert.equal(await page.count('#standingsBody .total-points'), 3);
  assert.equal(await page.isVisible('#raceRecordsCard'), false);
  down = false;
  await page.tap('#raceCard .load-error button');
  await page.see('#raceCard .race-chart');
  await page.see('.record-card');
});

browserTest('Legacy opens a past season with its chart, draft and transfers, and goes back', async ({ open }) => {
  const page = await open({ hash: '#standings/legacy' });
  await page.tap('.legacy-card-clickable');
  await page.see('#legacyRace .race-chart');
  assert.deepEqual(await page.texts('.legacy-detail-card h3'), ['Season Race', 'Season Records', 'Draft Recap', 'Transfers']);
  assert.equal(await page.count('.legacy-detail .draft-round-divider'), 15);
  await page.tap('#legacyBackBtn');
  await page.see('.legacy-grid');
  assert.equal(await page.count('#legacyRace'), 0);
});
