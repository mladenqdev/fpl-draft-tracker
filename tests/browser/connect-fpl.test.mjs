// Connecting an FPL account: the panel, the login code, disconnecting.
import { GOOD_CODE } from '../helpers/fake-fpl.mjs';
import { ME, browserTest } from '../helpers/browser-app.mjs';
import assert from 'node:assert/strict';

const ADDRESS = `https://draft.premierleague.com/#code=${GOOD_CODE}&state=x`;
const LINK = `fpl_link_${ME}`;
const openPanel = async (page) => {
  await page.tap('[data-fpl-action="open"]');
  await page.see('.fpl-link-steps');
};

const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1';
const ANDROID = 'Mozilla/5.0 (Linux; Android 16; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36';
const DESKTOP = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36';
for (const [device, userAgent, hint] of [
  ['an iPhone', IPHONE, 'tap Share, then Copy'],
  ['an Android phone', ANDROID, 'open it in your browser from the menu, then copy the address'],
  ['a computer', DESKTOP, null]
]) {
  browserTest(`the panel says how to copy the address on ${device}`, async ({ open }) => {
    const page = await open({ hash: '#live/pick', userAgent });
    await openPanel(page);
    const [, step] = await page.texts('.fpl-link-steps li p');
    if (hint) assert.ok(step.includes(hint), step);
    else assert.ok(step.endsWith('Copy the whole address.'), step);
  });
}

browserTest('the login link carries a challenge for the code kept on the device', async ({ open }) => {
  const page = await open({ hash: '#live/pick' });
  await openPanel(page);
  const href = await page.waitFor(() => document.querySelector('#fplLinkAuthorize[href]')?.href);
  const url = new URL(href);
  assert.equal(url.origin, 'https://account.premierleague.com');
  assert.equal(url.searchParams.get('code_challenge_method'), 'S256');
  const expected = await page.evaluate(async () => {
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(localStorage.getItem('fpl_pkce')));
    return btoa(String.fromCharCode(...new Uint8Array(digest))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  });
  assert.equal(url.searchParams.get('code_challenge'), expected);
});

browserTest('pasting the address connects the account and shows its team', async ({ open }) => {
  const page = await open({ hash: '#live/pick' });
  await openPanel(page);
  await page.type('#fplLinkInput', ADDRESS);
  await page.press('Enter');
  await page.see('.fpl-link-status', 'Connected');
  await page.see('#fplViewCard .player-name-tag', 'Pelley');
  assert.match(await page.storage(LINK), /^[\w-]{43}$/);
  assert.equal(await page.storage('fpl_pkce'), null);
});

browserTest('an address that does not work says why and can be replaced', async ({ open }) => {
  const page = await open({ hash: '#live/pick' });
  await openPanel(page);
  const wrong = 'https://draft.premierleague.com/#code=EXPIRED1&state=x';
  await page.type('#fplLinkInput', wrong);
  await page.press('Enter');
  await page.see('.fpl-link-error', 'expired or was already used');
  await page.tap('#fplLinkSubmit');
  await page.see('.fpl-link-error', 'You already tried that address');
  assert.equal(page.calls('/api/fpl/connect').length, 1);

  await page.evaluate(() => (document.getElementById('fplLinkInput').value = ''));
  await page.type('#fplLinkInput', ADDRESS);
  await page.tap('#fplLinkSubmit');
  await page.see('.fpl-link-status', 'Connected');
});

browserTest('Paste sends only an FPL address, never whatever else was copied', async ({ open }) => {
  const page = await open({ hash: '#live/pick' });
  await openPanel(page);
  const copy = (text) => page.evaluate((t) => void (navigator.clipboard.readText = async () => t), text);
  await copy('my secret password');
  await page.tap('[data-fpl-action="paste"]');
  await page.see('.fpl-link-error', 'That is not the FPL address');
  assert.equal(page.calls('/api/fpl/connect').length, 0);
  assert.equal(await page.evaluate(() => document.body.innerHTML.includes('my secret password')), false);

  await copy(ADDRESS);
  await page.tap('[data-fpl-action="paste"]');
  await page.see('.fpl-link-status', 'Connected');
});

browserTest('Disconnect asks first, then forgets the account here and on the server', async ({ open, world }) => {
  const page = await open({ hash: '#live/pick', connected: true });
  const key = await page.storage(LINK);
  await page.tap('[data-fpl-action="ask-disconnect"]');
  await page.tap('[data-fpl-action="cancel-disconnect"]');
  assert.equal(await page.storage(LINK), key);
  await page.tap('[data-fpl-action="ask-disconnect"]');
  await page.tap('[data-fpl-action="disconnect"]');
  await page.see('[data-fpl-action="open"]', 'Connect FPL');
  assert.equal(await page.storage(LINK), null);
  await page.waitFor(() => app._fplQueue.then(() => true));
  const res = await fetch(`${world.origin}/api/fpl/team`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ key })
  });
  assert.equal(res.status, 401);
});

browserTest('a link the server no longer knows is dropped with an explanation', async ({ open }) => {
  const page = await open({ hash: '#live/pick', storage: { [LINK]: 'x'.repeat(43) } });
  await page.see('.fpl-link-notice');
  await page.see('[data-fpl-action="open"]', 'Connect FPL');
  assert.equal(await page.storage(LINK), null);
});

browserTest('Cancel closes the panel and keeps the code challenge for the next time', async ({ open }) => {
  const page = await open({ hash: '#live/pick' });
  await openPanel(page);
  await page.waitFor(() => document.querySelector('#fplLinkAuthorize[href]'));
  const verifier = await page.storage('fpl_pkce');
  await page.type('#fplLinkInput', 'half an address');
  await page.tap('[data-fpl-action="close"]');
  await page.gone('.fpl-link-steps');
  await openPanel(page);
  assert.equal(await page.evaluate(() => document.getElementById('fplLinkInput').value), '');
  assert.equal(await page.storage('fpl_pkce'), verifier);
  assert.deepEqual(page.calls('/api/fpl/connect'), []);
});
