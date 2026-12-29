import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { ANA, BORIS } from './helpers/app-fixtures.mjs';
import { loadApp, plain, reply } from './helpers/app.mjs';

// Only what app.js decides. Real subscriptions need a browser.

function pushWorld(t, { permission = 'granted', answer = permission, subscribed = false, notify, regs, fetch, fields = {}, support = {} } = {}) {
  const subscription = { endpoint: 'https://push.example/1' };
  const calls = [];
  const registration = {
    scope: 'https://app.example/',
    active: true,
    pushManager: {
      getSubscription: async () => (subscribed ? subscription : null),
      subscribe: async (options) => (calls.push(options), subscription)
    }
  };
  const world = loadApp(t, {
    storage: notify ? { fpl_live_notify: notify } : {},
    fetch: fetch ?? { '/api/push/subscribe': {} },
    navigator: { serviceWorker: { getRegistrations: async () => regs?.(registration) ?? [registration] } },
    globals: { PushManager: class {}, Notification: { permission, requestPermission: async () => answer }, ...support }
  });
  const app = world.app({ vapidPublicKey: 'AQID', pushBackendEnabled: true, liveEntryId: ANA, ...fields });
  return { world, app, calls, button: world.$('#liveNotifyBtn') };
}

describe('the bell', () => {
  test('is hidden when the device or the server cannot do push', (t) => {
    for (const options of [{ fields: { vapidPublicKey: '' } }, { fields: { pushBackendEnabled: false } }]) {
      const { app, button } = pushWorld(t, options);
      app.updateNotifyButton();
      assert.equal(button.hidden, true);
    }
    const world = loadApp(t);
    const app = world.app({ vapidPublicKey: 'AQID', pushBackendEnabled: true });
    assert.equal(app.isPushSupported(), false);
  });

  test('is on only with permission and the setting, and says when it is blocked', (t) => {
    const look = (options) => {
      const { app, button } = pushWorld(t, options);
      app.updateNotifyButton();
      return [button.classList.contains('is-on'), button.classList.contains('is-denied')];
    };
    assert.deepEqual(look({ notify: 'on' }), [true, false]);
    assert.deepEqual(look({ notify: 'off' }), [false, false]);
    assert.deepEqual(look({ notify: 'on', permission: 'default' }), [false, false]);
    assert.deepEqual(look({ notify: 'on', permission: 'denied' }), [false, true]);
  });
});

describe('turning notifications on', () => {
  test('subscribes this browser for the team on screen', async (t) => {
    const { world, app, calls, button } = pushWorld(t);
    app.setupNotifyButton();
    await app.onNotifyButtonClick();
    assert.equal(calls[0].userVisibleOnly, true);
    assert.deepEqual([...calls[0].applicationServerKey], [1, 2, 3]);
    assert.deepEqual(world.requests, [
      { url: '/api/push/subscribe', method: 'POST', body: { subscription: { endpoint: 'https://push.example/1' }, entry_id: ANA } }
    ]);
    assert.equal(world.localStorage.getItem('fpl_live_notify'), 'on');
    assert.equal(button.classList.contains('is-on'), true);
  });

  test('stays off when the person says no, the server refuses or no team is chosen', async (t) => {
    const refused = pushWorld(t, { permission: 'default', answer: 'denied' });
    await refused.app.enablePush();
    assert.deepEqual(refused.world.requests, []);

    const failed = pushWorld(t, { fetch: { '/api/push/subscribe': reply(500, {}) } });
    await failed.app.enablePush();
    assert.match(failed.world.$('#errorMessage').text, /Could not enable/);

    const noTeam = pushWorld(t, { fields: { liveEntryId: null } });
    await noTeam.app.enablePush();
    assert.match(noTeam.world.$('#errorMessage').text, /Select a team first/);

    for (const { world } of [refused, failed, noTeam]) assert.equal(world.localStorage.getItem('fpl_live_notify'), null);
  });

  test('explains when the browser blocks it', async (t) => {
    const { world, app } = pushWorld(t, { permission: 'denied' });
    await app.onNotifyButtonClick();
    assert.match(world.$('#errorMessage').text, /blocked/);
  });
});

describe('turning notifications off', () => {
  test('tells the server and remembers it, even when the server fails', async (t) => {
    for (const fetch of [{ '/api/push/subscribe': {} }, { '/api/push/subscribe': () => Promise.reject(new Error('offline')) }]) {
      const { world, app } = pushWorld(t, { notify: 'on', subscribed: true, fetch });
      await app.onNotifyButtonClick();
      assert.deepEqual(world.requests, [{ url: '/api/push/subscribe', method: 'DELETE', body: { endpoint: 'https://push.example/1' } }]);
      assert.equal(world.localStorage.getItem('fpl_live_notify'), 'off');
    }
  });
});

describe('keeping the subscription right', () => {
  test('it follows the team chosen in the list, only while notifications are on', async (t) => {
    const on = pushWorld(t, { notify: 'on', subscribed: true, fields: { liveEntryId: BORIS } });
    await on.app.syncPushTeam();
    assert.equal(on.world.requests[0].body.entry_id, BORIS);
    for (const options of [{ subscribed: true }, { notify: 'on' }, { notify: 'on', subscribed: true, permission: 'default' }]) {
      const off = pushWorld(t, options);
      await off.app.syncPushTeam();
      assert.deepEqual(off.world.requests, []);
    }
  });

  test('a lost subscription is made again at start, for the default team', async (t) => {
    const { world, app, calls } = pushWorld(t, { notify: 'on', fields: { liveEntryId: null } });
    world.localStorage.setItem('fpl_default_team', BORIS);
    await app.ensurePushSubscription();
    assert.equal(calls.length, 1);
    assert.equal(world.requests[0].body.entry_id, BORIS);
  });

  test('nothing is done at start when notifications are off', async (t) => {
    const { world, app, calls } = pushWorld(t);
    await app.ensurePushSubscription();
    assert.deepEqual([calls, world.requests], [[], []]);
  });

  test('the service worker of the whole site is preferred to an old one', async (t) => {
    const old = { scope: 'https://app.example/static/', active: true };
    const pick = async (regs) => plain((await pushWorld(t, { regs }).app.swRegistration())?.scope ?? null);
    assert.equal(await pick((root) => [old, root]), 'https://app.example/');
    assert.equal(await pick(() => [{ scope: 'https://app.example/x/' }, old]), old.scope);
    assert.equal(await pick(() => []), null);
  });
});
