// Choosing a league: the first visit, the chips, leagues other than ours.
import { browserTest } from '../helpers/browser-app.mjs';
import { GUEST, HOME } from '../fixtures/browser/league.mjs';
import assert from 'node:assert/strict';

const chips = (page) => page.texts('.league-chip');
const loadByHand = async (page, id) => {
  await page.evaluate(() => (document.getElementById('leagueId').value = ''));
  await page.type('#leagueId', String(id));
  await page.tap('#loadLeague');
};

browserTest('Enter in the league field loads it', async ({ open }) => {
  const page = await open();
  await page.evaluate(() => (document.getElementById('leagueId').value = ''));
  await page.type('#leagueId', String(GUEST.id));
  await page.press('Enter');
  await page.see('#leagueName', GUEST.name);
});

browserTest('a first visit asks for a league and shows nothing else', async ({ open }) => {
  const page = await open({ league: null });
  await page.see('.chooser-card', 'Enter your league ID');
  assert.equal(await page.isVisible('.tabs'), false);
  assert.equal(await page.isVisible('.content'), false);
  assert.deepEqual(page.requests.filter((r) => r.path.startsWith('/api/league')), []);
});

browserTest('the league typed in is loaded, remembered and opened on the next visit', async ({ open }) => {
  const page = await open({ league: null });
  await page.type('#chooserLeagueId', String(HOME.id));
  await page.press('Enter');
  await page.see('#leagueName', HOME.name);
  await page.waitFor(() => document.querySelectorAll('#standingsBody tr').length === 3);
  assert.equal(await page.isVisible('#leagueChooser'), false);
  assert.equal(await page.storage('fpl_league_id'), String(HOME.id));

  await page.send('Page.reload');
  await page.waitFor(() => performance.getEntriesByType('navigation')[0].type === 'reload' && document.readyState === 'complete');
  await page.see('#leagueName', HOME.name);
  assert.equal(await page.isVisible('#leagueChooser'), false);
});

browserTest('something that is not a number is refused without asking the server', async ({ open }) => {
  const page = await open();
  await loadByHand(page, '42abc');
  await page.see('#errorToast', 'League ID must be a number');
  assert.equal(page.requests.some((r) => r.path.includes('42abc')), false);
  await page.see('#leagueName', HOME.name);
});

browserTest('a league that cannot be loaded is not remembered', async ({ open }) => {
  const page = await open();
  page.stub('/api/league/99/info', () => ({ status: 500, json: { error: 'Request failed with status code 404' } }));
  page.stub('/api/league/99/standings', () => ({ status: 500, json: { error: 'No such league' } }));
  page.stub('/api/league/99/monthly', () => ({ status: 500, json: { error: 'No such league' } }));
  page.stub('/api/league/99/story', () => ({ status: 500, json: { error: 'No such league' } }));
  await loadByHand(page, 99);
  await page.see('#errorToast', 'No such league');
  assert.equal(await page.storage('fpl_league_id'), String(HOME.id));
  assert.equal(JSON.parse(await page.storage('fpl_recent_leagues')).length, 1);
  // Nor does anything of it mix with the league that is open
  await page.see('#leagueName', HOME.name);
  await page.see('.cash-cell', '+3.500');
  assert.equal(await page.evaluate(() => app.leagueId), String(HOME.id));
  await page.tap('.tab[data-tab="stats"]');
  await page.tap('.sub-tab[data-subtab="bench"]');
  await page.see('.bench-table');
  assert.deepEqual(page.requests.filter((r) => r.path.startsWith('/api/league/99/') && r.path.endsWith('/bench')), []);
});

browserTest('the second league brings up chips to switch between them', async ({ open }) => {
  const page = await open();
  assert.equal(await page.isVisible('#leagueChips'), false);
  await loadByHand(page, GUEST.id);
  await page.see('#leagueName', GUEST.name);
  await page.see('.league-chip.active', GUEST.name);
  assert.deepEqual(await chips(page), [`${HOME.name}×`, GUEST.name]);

  await page.tap('.league-chip', HOME.name);
  await page.see('.league-chip.active', HOME.name);
  await page.see('#standingsBody', HOME.managers[0].entry_name);
  assert.equal(await page.storage('fpl_league_id'), String(HOME.id));
});

browserTest('× forgets a league, the open one cannot be forgotten', async ({ open }) => {
  const page = await open({ league: GUEST.id, storage: { fpl_recent_leagues: JSON.stringify([{ id: String(HOME.id), name: HOME.name }]) } });
  await page.see('.league-chip.active', GUEST.name);
  assert.equal(await page.count('.league-chip.active .chip-remove'), 0);
  await page.tap('.chip-remove');
  await page.gone('#leagueChips');
  assert.deepEqual(JSON.parse(await page.storage('fpl_recent_leagues')).map((l) => l.name), [GUEST.name]);
  await page.see('#leagueName', GUEST.name);
});

browserTest('a slow answer for the previous league does not replace the one chosen after it', async ({ open }) => {
  const page = await open();
  let release;
  const held = new Promise((resolve) => (release = resolve));
  const asked = new Promise((resolve) => {
    page.stub(`/api/league/${GUEST.id}/standings`, () => {
      resolve();
      return held;
    });
  });
  await loadByHand(page, GUEST.id);
  await asked;
  assert.equal(await page.evaluate(() => document.body.classList.contains('guest-league')), false);
  // The overlay covers the page meanwhile, the chips can still be used by script
  await page.evaluate((id) => {
    document.getElementById('leagueId').value = id;
    document.getElementById('loadLeague').click();
  }, HOME.id);
  await page.see('#leagueName', HOME.name);
  await page.gone('#loadingOverlay');
  release(null);
  await page.evaluate((id) => fetch(`/api/league/${id}/standings`).then((r) => r.json()), GUEST.id);
  assert.deepEqual(await page.texts('#leagueName'), [HOME.name]);
  assert.equal(await page.count('#standingsBody tr'), HOME.managers.length);
});

browserTest('another league has no Cash, no Legacy and no Pick team, Waivers or Scout team', async ({ open }) => {
  const page = await open({ league: GUEST.id });
  await page.waitFor((n) => document.querySelectorAll('#standingsBody tr').length === n, GUEST.managers.length);
  assert.equal(await page.isVisible('.col-cash, .cash-cell'), false);
  assert.equal(await page.isVisible('.sub-tab[data-subtab="legacy"]'), false);
  await page.tap('.sub-tab[data-subtab="monthly"]');
  await page.see('.monthly-table');
  assert.equal(await page.isVisible('.col-cash, .cash-cell'), false);

  await page.tap('.tab[data-tab="live"]');
  await page.see('#liveTeamSelect');
  assert.equal(await page.isVisible('#liveSubTabs'), false);
  assert.equal(await page.isVisible('#fplSection .card'), false);
});

browserTest('links to the home league’s own views fall back in another league', async ({ open }) => {
  const legacy = await open({ league: GUEST.id, hash: '#standings/legacy' });
  await legacy.see('#season-subtab');
  assert.equal(await legacy.hash(), '#standings/season');

  for (const segment of ['pick', 'waivers', 'scout']) {
    const live = await open({ league: GUEST.id, hash: `#live/${segment}` });
    await live.see('#liveCard');
    assert.equal(await live.hash(), '#live', segment);
  }
});

browserTest('a team name with HTML in it is shown as text', async ({ open }) => {
  const page = await open({ league: GUEST.id });
  await page.see('#standingsBody .team-name', 'Nuts & <b>Bolts</b>');
  await page.see('.race-chip-name', 'Nuts & <b>Bolts</b>');
  await page.tap('.tab[data-tab="live"]');
  await page.waitFor(() => document.querySelector('#liveTeamSelect option:nth-child(2), #liveTeamSelect')?.textContent.includes('<b>Bolts</b>'));
  assert.equal(await page.evaluate(() => [...document.querySelectorAll('.app b')].some((b) => b.textContent === 'Bolts')), false);
});
