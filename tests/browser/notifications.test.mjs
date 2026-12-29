// The bell on Live. The permission is Chrome's own, answered in advance; the
// push subscription is made up, since a real one needs Google's push service.
// So whether a message arrives on a phone is not covered by any test.
import { browserTest } from '../helpers/browser-app.mjs';
import assert from 'node:assert/strict';

const BELL = '#liveNotifyBtn';
const FAKE_PUSH = `if (navigator.serviceWorker) {
  let subscription = null;
  const pushManager = {
    getSubscription: async () => subscription,
    subscribe: async (options) => {
      window.subscribedWith = [options.userVisibleOnly, ...options.applicationServerKey];
      return (subscription = { endpoint: 'https://push.test/device' });
    }
  };
  navigator.serviceWorker.getRegistrations = async () => [{ scope: location.origin + '/', active: true, pushManager }];
}`;

async function openLive({ open, world }, options) {
  const config = await (await fetch(`${world.origin}/api/config`)).json();
  const calls = [];
  const page = await open({
    hash: '#live',
    script: FAKE_PUSH,
    stubs: {
      '/api/config': () => ({ json: { ...config, vapid_public_key: 'AQID', push_enabled: true } }),
      '/api/push/subscribe': (call) => (calls.push([call.method, call.body]), { json: { ok: true } })
    },
    ...options
  });
  await page.see(BELL);
  return { page, calls };
}
const subscription = { endpoint: 'https://push.test/device' };

browserTest('the bell turns notifications on for the team on screen, follows it, and turns them off', async (t) => {
  const { page, calls } = await openLive(t, { notifications: 'granted', storage: { fpl_default_team: '3001' } });
  await page.see('#livePitchContainer .player-card');
  await page.tap(BELL);
  await page.see(`${BELL}.is-on`, '🔔');
  assert.deepEqual(await page.evaluate('subscribedWith'), [true, 1, 2, 3]);
  assert.equal(await page.storage('fpl_live_notify'), 'on');
  await page.choose('#liveTeamSelect', '3003');
  await page.waitFor(() => document.querySelector('.pitch-row.gk .player-name-tag'));
  // The bell follows the list without a sign on the page
  for (let i = 0; i < 200 && calls.length < 2; i++) await new Promise((resolve) => setTimeout(resolve, 20));

  await page.tap(BELL);
  await page.see(`${BELL}:not(.is-on)`, '🔕');
  assert.equal(await page.storage('fpl_live_notify'), 'off');
  assert.deepEqual(calls, [
    ['POST', { subscription, entry_id: 3001 }],
    ['POST', { subscription, entry_id: 3003 }],
    ['DELETE', { endpoint: subscription.endpoint }]
  ]);
});

browserTest('without a team the bell asks for one first', async (t) => {
  const { page, calls } = await openLive(t, { notifications: 'granted' });
  await page.tap(BELL);
  await page.see('#errorToast', 'Select a team first');
  assert.deepEqual(calls, []);
});

browserTest('blocked notifications are explained', async (t) => {
  const { page, calls } = await openLive(t, { notifications: 'denied', storage: { fpl_default_team: '3001' } });
  await page.see(`${BELL}.is-denied`);
  await page.tap(BELL);
  await page.see('#errorToast', 'Notifications are blocked');
  assert.deepEqual(calls, []);
});

browserTest('a server that refuses leaves the bell off', async (t) => {
  const { page } = await openLive(t, { notifications: 'granted', storage: { fpl_default_team: '3001' } });
  page.expectsConsoleErrors = true;
  page.stub('/api/push/subscribe', () => ({ status: 500, json: {} }));
  await page.tap(BELL);
  await page.see('#errorToast', 'Could not enable notifications. Try again.');
  assert.equal(await page.isVisible(`${BELL}.is-on`), false);
  assert.equal(await page.storage('fpl_live_notify'), null);
});
