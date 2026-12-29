// Tabs, sub-tabs, links to them and the browser's back and forward buttons.
import { browserTest } from '../helpers/browser-app.mjs';
import assert from 'node:assert/strict';

// Every view: its address, and something only its finished content has
const VIEWS = [
  ['#standings/season', '#standingsBody .total-points'],
  ['#standings/monthly', '.monthly-table'],
  ['#standings/legacy', '.legacy-card'],
  ['#stats/playerdata', '.player-ep-row'],
  ['#stats/teamep', '.predictions-table'],
  ['#stats/inform', '.inform-table'],
  ['#stats/fixtures', '.fixtures-table'],
  ['#stats/bench', '.bench-table'],
  ['#stats/draft', '.draft-board'],
  ['#stats/transfers', '.transfer-item'],
  ['#games', '.game-row'],
  ['#live', '#liveTeamSelect'],
  ['#live/pick', '#fplLinkCard'],
  ['#live/waivers', '#fplLinkCard'],
  ['#live/scout', '.scout-summary']
];
const activeTabs = (page) =>
  page.evaluate(() =>
    [...document.querySelectorAll('.tab.active, .tab-content.active .sub-tab.active')]
      .filter((el) => el.checkVisibility())
      .map((el) => el.dataset.tab ?? el.dataset.subtab)
      .join('/')
  );
const labelOf = (hash) => (hash === '#games' ? 'games' : hash === '#live' ? 'live/live' : hash.slice(1));

browserTest('every tab and sub-tab opens with a tap and gets its own address', async ({ open }) => {
  const page = await open();
  for (const [hash, content] of VIEWS) {
    const [tab, subTab] = hash.slice(1).split('/');
    await page.tap(`.tab[data-tab="${tab}"]`);
    if (subTab) await page.tap(`#${tab}-tab .sub-tab[data-subtab="${subTab}"]`);
    await page.see(content);
    assert.equal(await page.hash(), hash);
    assert.equal(await activeTabs(page), labelOf(hash));
  }
});

browserTest('every view opens straight from its link', async ({ open }) => {
  for (const [hash, content] of VIEWS) {
    const page = await open({ hash });
    await page.see(content);
    assert.equal(await page.hash(), hash);
    assert.equal(await activeTabs(page), labelOf(hash));
  }
});

browserTest('old links to the Race show the season table, where the chart is now', async ({ open }) => {
  const page = await open({ hash: '#standings/race' });
  await page.see('#season-subtab .race-chart');
  assert.equal(await activeTabs(page), 'standings/season');
});

browserTest('back and forward go through the views in the order they were opened', async ({ open }) => {
  const page = await open({ hash: '#standings/season' });
  await page.tap('.sub-tab[data-subtab="monthly"]');
  await page.tap('.tab[data-tab="stats"]');
  await page.tap('.sub-tab[data-subtab="fixtures"]');
  await page.tap('.tab[data-tab="live"]');
  await page.tap('.sub-tab[data-subtab="scout"]');
  await page.see('.scout-summary');

  const arrivesAt = async (hash, content) => {
    await page.waitFor((h) => location.hash === h, hash);
    await page.see(content);
    assert.equal(await activeTabs(page), labelOf(hash));
  };
  await page.back();
  await arrivesAt('#live', '#liveCard');
  await page.back();
  await arrivesAt('#stats/fixtures', '.fixtures-table');
  await page.back();
  await arrivesAt('#stats/playerdata', '.player-ep-row');
  await page.back();
  await arrivesAt('#standings/monthly', '.monthly-table');
  await page.forward();
  await arrivesAt('#stats/playerdata', '.player-ep-row');
  await page.forward();
  await arrivesAt('#stats/fixtures', '.fixtures-table');
});

browserTest(
  'back to the plain address shows the standings again',
  async ({ open }) => {
    const page = await open();
    await page.tap('.tab[data-tab="games"]');
    await page.see('.game-row');
    await page.back();
    await page.waitFor(() => location.hash === '');
    assert.equal(await activeTabs(page), 'standings/season');
  }
);

browserTest('a tapped notification brings the open app to Live', async ({ open }) => {
  const page = await open({ hash: '#stats/draft' });
  await page.see('.draft-board');
  await page.evaluate(() =>
    navigator.serviceWorker.dispatchEvent(new MessageEvent('message', { data: { type: 'open-live' } }))
  );
  await page.see('#liveCard');
  assert.equal(await page.hash(), '#live');
});
