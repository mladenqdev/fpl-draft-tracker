// The player card that opens from the stats lists: ways in, ways out, focus.
import { browserTest } from '../helpers/browser-app.mjs';
import assert from 'node:assert/strict';

const CARD = '#playerModal.is-card .player-modal-content';
const cardLoaded = async (page) => {
  await page.see(CARD);
  await page.see('#playerCardDetails h4', 'Next fixtures');
};
const focused = (page) =>
  page.evaluate(() => {
    const el = document.activeElement;
    const list = el.closest('.subtab-content')?.id ?? '';
    return el.dataset.cardRef ? `${list} ${[...document.querySelectorAll(`#${list} [data-card-ref]`)].indexOf(el)}` : el.tagName;
  });

browserTest('a tap on a player opens the card from every list', async ({ open }) => {
  for (const [hash, selector, nameSelector, prepare] of [
    ['#stats/playerdata', '.player-ep-row', '.ep-player-name'],
    ['#stats/inform', '.inform-table tbody tr', '.player-name'],
    ['#stats/teamep', '#pred-details-3001 .player-chip', '.chip-name', (page) => page.tap('.prediction-row', 'Nightjar FC')],
    ['#stats/transfers', '.transfer-in', null]
  ]) {
    const page = await open({ hash });
    await prepare?.(page);
    await page.see(selector);
    const name = await page.evaluate(
      (sel, inner) => {
        const row = document.querySelector(sel);
        return (inner ? row.querySelector(inner).firstChild : row.firstChild).textContent.replace('⬆', '').trim();
      },
      selector,
      nameSelector
    );
    await page.tap(selector);
    await cardLoaded(page);
    const [title] = await page.texts('#playerCardHeader h3');
    assert.ok(title.endsWith(name), `${hash}: tapped ${name}, got ${title}`);
  }
});

browserTest('the card has the next fixtures, per game numbers and the last matches', async ({ open }) => {
  const page = await open({ hash: '#stats/playerdata' });
  await page.tap('.player-ep-row', 'Marsen');
  await cardLoaded(page);
  assert.deepEqual(await page.texts('#playerCardDetails h4'), ['Next fixtures', 'Per game played', 'Season', 'Last 5 matches']);
  const fixtures = await page.texts('.player-card-fixtures li');
  assert.equal(fixtures.length, 5);
  assert.match(fixtures[0], /^GW18 TOT \(A\)$/);
  assert.deepEqual((await page.texts('.player-card-matches li span:first-child')), ['GW17', 'GW16', 'GW15', 'GW14', 'GW13']);
});

for (const [way, close] of [
  ['×', (page) => page.tap('.player-modal-close')],
  ['the backdrop', (page) => page.tapAt(206, 12)],
  ['Escape', (page) => page.press('Escape')]
]) {
  browserTest(`${way} closes the card and gives focus back to the row`, async ({ open }) => {
    const page = await open({ hash: '#stats/inform' });
    await page.tap('.inform-table tbody tr:nth-child(3)');
    await cardLoaded(page);
    await close(page);
    await page.gone('#playerModal');
    assert.equal(await focused(page), 'inform-subtab 2');
    assert.equal(await page.hash(), '#stats/inform');
  });
}

browserTest('the browser’s back button closes the card', async ({ open }) => {
  const page = await open({ hash: '#stats/inform' });
  await page.tap('.sub-tab[data-subtab="playerdata"]');
  await page.tap('.player-ep-row');
  await cardLoaded(page);
  await page.back();
  await page.gone('#playerModal');
  await page.see('.inform-table');
  assert.equal(await page.evaluate(() => document.documentElement.classList.contains('player-modal-open')), false);
});

browserTest('works from the keyboard and keeps Tab inside', async ({ open }) => {
  const page = await open({ hash: '#stats/inform' });
  await page.see('.inform-table');
  for (const key of ['Enter', ' ']) {
    await page.evaluate(() => document.querySelector('.inform-table tbody tr').focus());
    await page.press(key);
    await cardLoaded(page);
    for (let i = 0; i < 3; i++) {
      await page.press('Tab', { shift: i === 2 });
      assert.equal(await page.evaluate(() => !!document.activeElement.closest('#playerModal')), true);
    }
    await page.press('Escape');
    await page.gone('#playerModal');
  }
});

browserTest('the page behind stays where it is while the card is open', async ({ open }) => {
  const page = await open({ hash: '#stats/playerdata' });
  await page.see('.player-ep-row');
  const swipeUp = () => page.send('Input.synthesizeScrollGesture', { x: 206, y: 700, yDistance: -300, speed: 3000 });
  const scrollY = () => page.evaluate('Math.round(scrollY)');
  await swipeUp();
  const before = await scrollY();
  assert.ok(before > 100, `the swipe should scroll the page itself, got ${before}`);
  await page.tap('.player-ep-row:nth-child(8)');
  await cardLoaded(page);
  const open_ = await scrollY();
  await swipeUp();
  await swipeUp();
  assert.equal(await scrollY(), open_);
  await page.press('Escape');
  await page.gone('#playerModal');
  assert.equal(await scrollY(), open_);
});

browserTest('a card that fails to load can be tried again', async ({ open }) => {
  const page = await open({ hash: '#stats/inform' });
  await page.see('.inform-table');
  const ref = await page.evaluate(() => document.querySelector('.inform-table [data-card-ref]').dataset.cardRef.slice(3));
  let down = true;
  page.stub(`/api/player/${ref}/card`, () => down && { status: 500, json: { error: 'FPL is updating' } });
  await page.tap('.inform-table tbody tr');
  await page.see('#playerCardDetails .fpl-link-error', 'FPL is updating');
  down = false;
  await page.tap('[data-card-action="retry"]');
  await cardLoaded(page);
});

browserTest('a card opened twice is fetched once', async ({ open }) => {
  const page = await open({ hash: '#stats/inform' });
  for (let i = 0; i < 2; i++) {
    await page.tap('.inform-table tbody tr');
    await cardLoaded(page);
    await page.tap('.player-modal-close');
    await page.gone('#playerModal');
  }
  assert.equal(page.requests.filter((r) => r.path.startsWith('/api/player/')).length, 1);
});

browserTest(
  'focus goes back to the row that was tapped when the player is listed twice',
  async ({ open }) => {
    const page = await open({ hash: '#stats/transfers' });
    await page.see('.transfer-item');
    const twice = await page.evaluate(() => {
      const rows = [...document.querySelectorAll('[data-card-ref]')];
      const second = rows.findIndex((el, i) => rows.slice(0, i).some((other) => other.dataset.cardRef === el.dataset.cardRef));
      rows[second].id = 'tapped';
      return second;
    });
    await page.tap('#tapped');
    await cardLoaded(page);
    await page.press('Escape');
    await page.gone('#playerModal');
    assert.equal(await focused(page), `transfers-subtab ${twice}`);
  }
);

browserTest(
  'focus goes back to the row when another tab lists the same player',
  async ({ open }) => {
    const page = await open({ hash: '#stats/teamep' });
    await page.see('.predictions-table');
    await page.tap('.sub-tab[data-subtab="inform"]');
    await page.see('.inform-table');
    const row = await page.evaluate(() => {
      const rows = [...document.querySelectorAll('.inform-table [data-card-ref]')];
      const index = rows.findIndex((el) => document.querySelector(`#teamep-subtab [data-card-ref="${el.dataset.cardRef}"]`));
      rows[index].id = 'tapped';
      return index;
    });
    await page.tap('#tapped');
    await cardLoaded(page);
    await page.press('Escape');
    await page.gone('#playerModal');
    assert.equal(await focused(page), `inform-subtab ${row}`);
  }
);
