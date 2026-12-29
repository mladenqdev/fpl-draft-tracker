// Nothing may be wider than the screen: on a phone that makes the whole page
// slide sideways.
import { browserTest } from '../helpers/browser-app.mjs';
import { GUEST } from '../fixtures/browser/league.mjs';
import assert from 'node:assert/strict';

const VIEWS = [
  ['standings', 'season', '#raceRecordsCard .record-card'],
  ['standings', 'monthly', '.monthly-table'],
  ['standings', 'legacy', '.legacy-card'],
  ['games', null, '.game-row'],
  ['stats', 'playerdata', '.player-ep-row'],
  ['stats', 'teamep', '.predictions-table'],
  ['stats', 'inform', '.inform-table'],
  ['stats', 'fixtures', '.fixtures-table'],
  ['stats', 'bench', '.bench-table'],
  ['stats', 'draft', '.draft-board'],
  ['stats', 'transfers', '.transfer-item'],
  ['live', 'live', '#livePitchContainer .player-card'],
  ['live', 'pick', '#fplViewCard .player-card'],
  ['live', 'waivers', '#fplViewCard .fpl-order'],
  ['live', 'scout', '.scout-table']
];

for (const width of [320, 412, 1280]) {
  const device = { width, mobile: width < 1000 };

  browserTest(`every view fits a screen ${width} px wide`, async ({ open }) => {
    const page = await open({ ...device, connected: true, storage: { fpl_default_team: '3002' } });
    const tooWide = {};
    for (const [tab, subTab, content] of VIEWS) {
      await page.tap(`.tab[data-tab="${tab}"]`);
      if (subTab) await page.tap(`#${tab}-tab .sub-tab[data-subtab="${subTab}"]`);
      await page.see(content);
      const overflow = await page.overflow();
      if (overflow.length) tooWide[`${tab}/${subTab ?? ''}`] = overflow;
    }
    assert.deepEqual(tooWide, {});
  });

  browserTest(`everything that opens on top or unfolds fits a screen ${width} px wide`, async ({ open }) => {
    const page = await open({ ...device, hash: '#stats/playerdata' });
    const tooWide = {};
    const check = async (name) => {
      const overflow = await page.overflow();
      if (overflow.length) tooWide[name] = overflow;
    };
    await page.tap('.player-ep-row');
    await page.see('.player-card-matches');
    await check('player card');
    await page.press('Escape');
    await page.tap('#filtersBtn');
    await page.see('.filters-modal-content');
    await check('filters');
    await page.tap('.modal-footer button');
    await page.tap('.sub-tab[data-subtab="teamep"]');
    await page.tap('.prediction-row');
    await page.see('.squad-breakdown');
    await check('team players');
    await page.tap('.sub-tab[data-subtab="bench"]');
    await page.tap('.bench-row');
    await page.see('.bench-details .gw-chip');
    await check('bench gameweeks');
    await page.tap('.tab[data-tab="games"]');
    await page.tap('.game-row.clickable');
    await page.see('.game-stats');
    await check('match stats');
    await page.tap('.tab[data-tab="standings"]');
    await page.tap('.sub-tab[data-subtab="legacy"]');
    await page.tap('.legacy-card-clickable');
    await page.see('.legacy-detail .draft-board');
    await check('past season');
    await page.tap('.tab[data-tab="live"]');
    await page.tap('.sub-tab[data-subtab="pick"]');
    await page.tap('[data-fpl-action="open"]');
    await page.see('.fpl-link-steps');
    await check('connect panel');
    assert.deepEqual(tooWide, {});
  });
}

browserTest('the free agent list and the unsaved bar fit the narrowest phones', async ({ open }) => {
  const page = await open({ width: 320, hash: '#live/waivers', connected: true });
  await page.tap('[data-fpl-action="picker-open"]');
  await page.see('#fplPickerResults .fpl-row');
  assert.deepEqual(await page.overflow(), []);
  await page.tap('[data-fpl-action="picker-close"]');
  await page.tap('.sub-tab[data-subtab="pick"]');
  await page.tap('#fplViewCard .player-card', 'Bramley');
  await page.tap('#fplViewCard .player-card', 'Kesberg');
  await page.see('.fpl-bar');
  assert.deepEqual(await page.overflow(), []);
});

browserTest('league chips and long names fit the narrowest phones', async ({ open }) => {
  const names = ['A league with quite a long name', 'Harbour Lane Draft', 'Yet another league'];
  const page = await open({
    width: 320,
    league: GUEST.id,
    storage: { fpl_recent_leagues: JSON.stringify(names.map((name, i) => ({ id: String(900 + i), name }))) }
  });
  await page.waitFor(() => document.querySelectorAll('.league-chip').length === 4);
  assert.deepEqual(await page.overflow(), []);
});
