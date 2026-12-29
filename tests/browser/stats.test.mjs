import { browserTest } from '../helpers/browser-app.mjs';
import assert from 'node:assert/strict';

const names = (page) => page.texts('.ep-player-name');

browserTest('Player Data lists free players by expected points', async ({ open, world }) => {
  const page = await open({ hash: '#stats/playerdata' });
  await page.see('.player-ep-row');
  assert.equal(await page.count('.player-ep-row'), 20);
  assert.deepEqual(await page.texts('#playerDataTitle, #playerDataSubtitle'), ['by Predicted Points', 'for next GW']);
  const points = (await page.texts('.ep-points')).map(Number);
  assert.deepEqual(points, [...points].sort((a, b) => b - a));
  const owned = new Set([3001, 3002, 3003].flatMap(world.squadOf).map((id) => world.player(id).web_name));
  assert.deepEqual((await names(page)).filter((name) => owned.has(name)), []);
});

browserTest('All Players also has the owned ones, with their owner', async ({ open }) => {
  const page = await open({ hash: '#stats/playerdata' });
  await page.tap('#playerDataFilterAll');
  // Pelley is one of Nightjar FC's midfielders
  await page.type('#playerSearch', 'pelley');
  await page.waitFor(() => document.querySelectorAll('.player-ep-row').length === 1);
  assert.deepEqual(await page.texts('.owned-chip'), ['Owned by Ines Kovarsson']);
  await page.tap('#playerDataFilterAvailable');
  await page.see('.no-results', 'No players found');
});

browserTest('the filters sort and narrow the list', async ({ open }) => {
  const page = await open({ hash: '#stats/playerdata' });
  await page.see('.player-ep-row');
  await page.tap('#filtersBtn');
  for (const position of ['GK', 'MID', 'FWD']) await page.tap('.checkbox-label', position);
  await page.choose('#sortBySelect', 'minutes');
  await page.tap('.modal-footer button');
  await page.gone('#filtersModal');
  assert.deepEqual(await page.texts('#playerDataTitle'), ['DEF by Minutes']);
  assert.deepEqual([...new Set(await page.texts('.player-ep-row .ep-pos'))], ['DEF']);
  const minutes = (await page.texts('.ep-points')).map(Number);
  assert.deepEqual(minutes, [...minutes].sort((a, b) => b - a));
});

browserTest(
  'filters closed with × change nothing',
  async ({ open }) => {
    const page = await open({ hash: '#stats/playerdata' });
    await page.see('.player-ep-row');
    await page.tap('#filtersBtn');
    await page.tap('.checkbox-label', 'DEF');
    await page.tap('#filtersModal .modal-close');
    await page.gone('#filtersModal');
    await page.type('#playerSearch', 'marsen');
    // Marsen, a defender, is the best free player
    await page.waitFor(() => document.querySelectorAll('.player-ep-row').length <= 1);
    assert.deepEqual(await names(page), ['Marsen']);
  }
);

browserTest('Team xP opens a team’s players', async ({ open }) => {
  const page = await open({ hash: '#stats/teamep' });
  await page.see('.predictions-info', 'Predicted points for GW 18 (based on GW 17 lineup)');
  assert.equal(await page.count('.prediction-row'), 3);
  await page.tap('.prediction-row', 'Nightjar FC');
  await page.see('#pred-details-3001 .player-chip', 'Pelley');
  assert.equal(await page.evaluate(() => document.querySelectorAll('#pred-details-3001 .squad-section:first-child .player-chip').length), 11);
  await page.tap('.prediction-row', 'Nightjar FC');
  await page.gone('#pred-details-3001');
});

browserTest('In Form adds up the last five gameweeks', async ({ open }) => {
  const page = await open({ hash: '#stats/inform' });
  await page.see('.inform-info', 'Based on GW 13 - GW 17');
  const rows = await page.evaluate(() =>
    [...document.querySelectorAll('.inform-table tbody tr')].map((row) => ({
      weeks: [...row.querySelectorAll('.gw-pts')].map((td) => Number(td.textContent)),
      total: Number(row.querySelector('.inform-total').textContent)
    }))
  );
  assert.equal(rows.length, 10);
  for (const { weeks, total } of rows) assert.equal(weeks.reduce((a, b) => a + b), total);
});

browserTest('Fixtures ranks the clubs from the easiest run to the hardest', async ({ open }) => {
  const page = await open({ hash: '#stats/fixtures' });
  await page.see('.fixtures-info', 'Showing GW 18 - GW 20');
  assert.equal(await page.count('.fixtures-table tbody tr'), 20);
  const averages = (await page.texts('.avg-cell')).map(Number);
  assert.deepEqual(averages, [...averages].sort((a, b) => a - b));
});

browserTest('Bench Pts opens a manager’s gameweeks', async ({ open }) => {
  const page = await open({ hash: '#stats/bench' });
  await page.see('.bench-info', 'Data through GW 17');
  await page.tap('.bench-row');
  await page.see('.bench-details .gw-chip');
  const { total, weeks } = await page.evaluate(() => ({
    total: Number(document.querySelector('.bench-total').textContent),
    weeks: [...document.querySelector('.bench-details').querySelectorAll('.gw-pts')].map((el) => Number(el.textContent))
  }));
  assert.equal(weeks.length, 17);
  assert.equal(weeks.reduce((a, b) => a + b), total);
});

browserTest('Draft shows 15 rounds; steals and busts are locked until gameweek 19', async ({ open }) => {
  const page = await open({ hash: '#stats/draft' });
  await page.see('.draft-summary-detail', 'Unlock after GW19');
  assert.equal(await page.count('.draft-round-divider'), 15);
  assert.equal(await page.count('.draft-pick-name'), 45);
  assert.equal((await page.texts('.draft-pick-name')).filter((name) => name.includes('🤖')).length, 1);
});

browserTest('Transfers can be narrowed to one manager', async ({ open }) => {
  const page = await open({ hash: '#stats/transfers' });
  await page.see('.transfer-item');
  assert.equal(await page.count('.transfer-item'), 8);
  assert.equal(await page.count('.transfer-denied'), 2);
  await page.tap('.manager-filter-chips .filter-chip', 'Tomo');
  assert.deepEqual(await page.texts('.transfer-manager'), ['Tomo', 'Tomo']);
  assert.deepEqual(await page.texts('.transfer-gw-header'), ['Gameweek 11', 'Gameweek 8']);
  await page.tap('.manager-filter-chips .filter-chip', 'All');
  assert.equal(await page.count('.transfer-item'), 8);
});

browserTest('each list says so when its data cannot be loaded, and can be tried again', async ({ open }) => {
  const page = await open();
  for (const [subTab, path, message, content] of [
    ['playerdata', '/api/players/data', 'Failed to load player data', '.player-ep-row'],
    ['bench', '/api/league/4242/bench', 'Failed to load bench statistics', '.bench-table'],
    ['draft', '/api/league/4242/draft', 'Failed to load draft recap', '.draft-board'],
    ['transfers', '/api/league/4242/transactions', 'Failed to load transfer history', '.transfer-item'],
    ['teamep', '/api/league/4242/predictions', 'Failed to load predictions', '.predictions-table'],
    ['inform', '/api/players/in-form', 'Failed to load in-form players', '.inform-table'],
    ['fixtures', '/api/fixtures/difficulty', 'Failed to load fixtures', '.fixtures-table']
  ]) {
    let down = true;
    page.stub(path, () => down && { status: 500, json: { error: 'FPL is updating' } });
    if (subTab === 'playerdata') await page.tap('.tab[data-tab="stats"]');
    else await page.tap(`.sub-tab[data-subtab="${subTab}"]`);
    await page.see(`#${subTab}-subtab .error-state`, `${message}: FPL is updating`);
    assert.deepEqual(await page.overflow(), []);
    down = false;
    await page.tap(`#${subTab}-subtab .load-error button`);
    await page.see(content);
    assert.equal(await page.isVisible('.load-error'), false);
  }
});

browserTest('typing in the search filters once, after a pause', async ({ open }) => {
  const page = await open({ hash: '#stats/playerdata' });
  await page.see('.player-ep-row');
  const shownWhileTyping = await page.evaluate(() => {
    window.searches = 0;
    const search = app.handlePlayerSearch;
    app.handlePlayerSearch = (...args) => (window.searches++, search.apply(app, args));
    const field = document.getElementById('playerSearch');
    for (const text of ['m', 'mar', 'marsen']) {
      field.value = text;
      field.dispatchEvent(new Event('input', { bubbles: true }));
    }
    return document.querySelectorAll('.player-ep-row').length;
  });
  assert.equal(shownWhileTyping, 20);
  await page.waitFor(() => document.querySelectorAll('.player-ep-row').length === 1);
  assert.deepEqual(await names(page), ['Marsen']);
  assert.equal(await page.evaluate('searches'), 1);
});
