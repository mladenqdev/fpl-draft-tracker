import { browserTest } from '../helpers/browser-app.mjs';
import assert from 'node:assert/strict';

const TILE = '#livePitchContainer .player-card';
const pitchLoaded = (page) => page.waitFor((sel) => document.querySelectorAll(sel).length === 15, TILE);
const score = async (page) => (await page.texts('#livePitchContainer .pitch-points'))[0];
const comesBack = (page) => page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));

browserTest('asks for a team, then shows its pitch', async ({ open }) => {
  const page = await open({ hash: '#live' });
  await page.see('#livePitchContainer .empty-state', 'Select a team to view live points');
  assert.deepEqual(await page.texts('#liveTeamSelect option:not([disabled])'), [
    'Offside Again (Tomo Lind)',
    'The Unstoppable Wanderers (Bartholomew Featherstone)',
    'Nightjar FC (Ines Kovarsson)'
  ]);
  await page.choose('#liveTeamSelect', '3001');
  await pitchLoaded(page);
  await page.see('#liveStatus', 'Live');
  assert.deepEqual(await page.texts('#livePitchContainer .pitch-formation'), ['4-4-2']);
  assert.equal(await page.count('.bench-players .player-card'), 4);
  // The gameweek is over, so this is also the GW column of the season table
  const inTable = await page.evaluate(
    () => [...document.querySelectorAll('#standingsBody tr')].find((tr) => tr.textContent.includes('Nightjar')).querySelector('.gw-points').textContent
  );
  assert.equal(await score(page), inTable);
});

browserTest('another team in the list replaces the pitch', async ({ open, world }) => {
  const page = await open({ hash: '#live', storage: { fpl_default_team: '3001' } });
  await pitchLoaded(page);
  await page.choose('#liveTeamSelect', '3003');
  const keeper = world.player(world.squadOf(3003)[0]).web_name;
  await page.see('.pitch-row.gk .player-name-tag', keeper);
  await pitchLoaded(page);
});

browserTest(
  'a slow answer for the previous team does not replace the one chosen after it',
  async ({ open, world }) => {
    const page = await open({ hash: '#live' });
    let release;
    const held = new Promise((resolve) => (release = resolve));
    const path = '/api/league/4242/live/3001';
    const late = await (await fetch(world.origin + path)).json();
    page.stub(path, () => held);
    await page.choose('#liveTeamSelect', '3001');
    await page.waitFor(() => !document.querySelector('#livePitchContainer .player-card'));
    await page.choose('#liveTeamSelect', '3003');
    await pitchLoaded(page);
    release({ json: late });
    await page.evaluate((url) => fetch(url).then((r) => r.json()), path);
    await page.evaluate(() => new Promise((resolve) => setTimeout(resolve)));
    const keeper = world.player(world.squadOf(3003)[0]).web_name;
    assert.deepEqual(await page.texts('.pitch-row.gk .player-name-tag'), [keeper]);
  }
);

browserTest('the star makes a team the default for the next visit', async ({ open }) => {
  const page = await open({ hash: '#live' });
  await page.choose('#liveTeamSelect', '3002');
  await pitchLoaded(page);
  await page.tap('#setDefaultTeam');
  await page.see('#setDefaultTeam.is-default', '★');
  assert.equal(await page.storage('fpl_default_team'), '3002');

  await page.send('Page.reload');
  await page.waitFor(() => performance.getEntriesByType('navigation')[0].type === 'reload');
  await pitchLoaded(page);
  assert.equal(await page.evaluate(() => document.getElementById('liveTeamSelect').value), '3002');
  await page.tap('#setDefaultTeam');
  await page.see('#setDefaultTeam', '☆');
  assert.equal(await page.storage('fpl_default_team'), null);
});

browserTest('a tap on a player opens his match', async ({ open }) => {
  const page = await open({ hash: '#live', storage: { fpl_default_team: '3001' } });
  await pitchLoaded(page);
  await page.tap(TILE, 'Pelley');
  await page.see('#playerModal h3', 'Pelley');
  await page.see('#playerModal .modal-stat-label', 'Minutes');
  await page.see('#playerModal .modal-stat-value', 'FT');
  await page.tap('.player-modal-close');
  await page.gone('#playerModal');
});

browserTest('the info button explains the refresh', async ({ open }) => {
  const page = await open({ hash: '#live' });
  await page.tap('#liveInfoBtn');
  await page.see('#liveInfoTooltip.show', '30 seconds');
  await page.tap('#leagueInfo');
  await page.waitFor(() => !document.querySelector('#liveInfoTooltip.show'));
});

browserTest('players have photos; without one the jersey shows', async ({ open }) => {
  const visible = (page, cls) =>
    page.evaluate((sel, c) => [...document.querySelectorAll(`${sel} ${c}`)].filter((el) => el.checkVisibility() && el.naturalWidth > 0).length, TILE, cls);
  const withPhotos = await open({ hash: '#live', storage: { fpl_default_team: '3001' } });
  await pitchLoaded(withPhotos);
  await withPhotos.waitFor((sel) => [...document.querySelectorAll(`${sel} .player-photo`)].filter((i) => i.naturalWidth > 0).length >= 11, TILE);
  assert.equal(await visible(withPhotos, '.jersey-img'), 0);

  const without = await open({ hash: '#live', storage: { fpl_default_team: '3001' }, photos: false });
  await pitchLoaded(without);
  await without.evaluate(() => scrollTo(0, document.body.scrollHeight));
  await without.waitFor((sel) => !document.querySelector(`${sel} .player-photo`), TILE);
  await without.waitFor((sel) => [...document.querySelectorAll(`${sel} .jersey-img`)].every((i) => i.naturalWidth > 0), TILE);
  assert.equal(await visible(without, '.jersey-img'), 15);
});

browserTest('during a gameweek: points, provisional bonus, opponents and a projected substitute', { during: true }, async ({ open }) => {
  const page = await open({ hash: '#live', storage: { fpl_default_team: '3002' } });
  await pitchLoaded(page);
  const tile = (name) =>
    page.evaluate(
      (sel, n) => {
        const card = [...document.querySelectorAll(sel)].find((el) => el.querySelector('.player-name-tag').textContent === n);
        return card.innerText.trim().split(/\s*\n\s*/).join(' ');
      },
      TILE,
      name
    );
  assert.equal(await tile('Pelton'), 'Pelton 12 ⚽⚽ +3');
  assert.equal(await page.count(`${TILE} .bonus-badge.provisional`), 2);
  assert.equal(await tile('Lorwick'), 'Lorwick EVE (A)');
  // Dalley's match is over and he did not play
  assert.equal(await tile('Lorado'), 'AUTO Lorado 1');
  assert.equal(await tile('Dalley'), 'OUT Dalley 0');
  assert.equal(await page.count('.bench-players .projected-out'), 1);
});

browserTest('coming back to the app refreshes the points and marks what changed', { during: true }, async ({ open, world }) => {
  const page = await open({ hash: '#live', storage: { fpl_default_team: '3002' } });
  await pitchLoaded(page);
  const path = '/api/league/4242/live/3002';
  const answer = await (await fetch(world.origin + path)).json();
  // Changes are measured from the first refresh on
  await comesBack(page);
  await page.waitFor(() => Object.keys(app.lastLivePoints).length === 15);
  const scorer = answer.starting_xi.find((p) => p.name === 'Fenton');
  scorer.goals += 1;
  scorer.points += 5;
  scorer.display_points += 5;
  answer.total_points += 5;
  page.stub(path, () => ({ json: answer }));
  await comesBack(page);
  await page.see(`${TILE}.points-changed`, 'Fenton');
  assert.equal(await page.count(`${TILE}.points-changed`), 1);
  assert.equal(await score(page), String(answer.total_points));
});

browserTest('in the background nothing is refreshed, coming back does it at once', { during: true }, async ({ open }) => {
  const path = '/api/league/4242/live/3002';
  const page = await open({ hash: '#live', storage: { fpl_default_team: '3002' } });
  await pitchLoaded(page);
  await page.waitFor(() => app.livePollTimer !== null);
  assert.equal(page.calls(path).length, 1);
  const turn = (hidden) =>
    page.evaluate((value) => {
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => value });
      document.dispatchEvent(new Event('visibilitychange'));
    }, hidden);
  await turn(true);
  assert.equal(await page.evaluate(() => app.livePollTimer), null);
  await turn(false);
  await page.waitFor(() => app.livePollTimer !== null);
  assert.equal(page.calls(path).length, 2);
});

browserTest('a team that failed to load can be tried again', async ({ open }) => {
  const page = await open({ hash: '#live' });
  page.expectsConsoleErrors = true;
  let down = true;
  page.stub('/api/league/4242/live/3001', () => down && { status: 500, json: { error: 'FPL is updating' } });
  await page.choose('#liveTeamSelect', '3001');
  await page.see('#livePitchContainer .error-state', 'Failed to load live data: FPL is updating');
  assert.deepEqual(await page.overflow(), []);
  down = false;
  await page.tap('#livePitchContainer .load-error button');
  await pitchLoaded(page);
});

browserTest('a lost connection keeps the pitch and says Disconnected', { during: true }, async ({ open }) => {
  const page = await open({ hash: '#live', storage: { fpl_default_team: '3002' } });
  page.expectsConsoleErrors = true;
  await pitchLoaded(page);
  page.stub('/api/league/4242/live/3002', () => 'block');
  await comesBack(page);
  await page.see('#liveStatus', 'Disconnected');
  assert.equal(await page.count(TILE), 15);
});
