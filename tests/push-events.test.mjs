// supabase/functions/fpl-live-poll/index.ts, the real file: its npm import
// line removed, types stripped by Node, run with a fake Deno and web-push.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import * as nodeModule from 'node:module';
import path from 'node:path';
import { describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const file = path.join(path.dirname(fileURLToPath(import.meta.url)), '../supabase/functions/fpl-live-poll/index.ts');
const skip =
  typeof nodeModule.stripTypeScriptTypes !== 'function' &&
  `needs module.stripTypeScriptTypes (Node 22.13 or newer), this is ${process.version}`;

function compile() {
  const importLine = /^import webpush from 'npm:web-push@[\d.]+'$/m;
  const source = fs.readFileSync(file, 'utf8');
  assert.match(source, importLine, 'the web-push import looks different, adjust this test');
  // Marked experimental, which would print a warning in every run
  const { emitWarning } = process;
  process.emitWarning = () => {};
  try {
    return nodeModule.stripTypeScriptTypes(source.replace(importLine, ''));
  } finally {
    process.emitWarning = emitWarning;
  }
}
const script = skip ? null : new vm.Script(compile(), { filename: file });

const SECRET = 'push-secret';
const ENTRY = 3001;
const LEAGUE = 4242;
const GW = 5;

/**
 * The function with its database and our own API faked. `live[entry]` is what
 * /api/league/…/live/{entry} answers, `subscriptions` and `snapshots` are the
 * tables. A subscription's `fails` is the status its push service answers.
 */
function startFunction({ live = {}, subscriptions = [], secret = SECRET } = {}) {
  let handler;
  const fn = { live, subscriptions, snapshots: new Map(), sent: [], requests: [] };
  const json = (body) => new Response(JSON.stringify(body));
  const eq = (params, name) => params.get(name)?.replace(/^eq\./, '');

  async function database(url, init) {
    const table = url.pathname.split('/').pop();
    const method = init.method ?? 'GET';
    if (table === 'push_subscriptions' && method === 'GET') {
      const entry = eq(url.searchParams, 'entry_id');
      return json(fn.subscriptions.filter((s) => !entry || String(s.entry_id) === entry));
    }
    if (table === 'push_subscriptions' && method === 'DELETE') {
      const id = eq(url.searchParams, 'id');
      fn.subscriptions = fn.subscriptions.filter((s) => s.id !== id);
      return new Response(null, { status: 204 });
    }
    if (table === 'live_snapshot' && method === 'GET') {
      const row = fn.snapshots.get(`${eq(url.searchParams, 'entry_id')}:${eq(url.searchParams, 'gw')}`);
      return json(row ? [row] : []);
    }
    if (table === 'live_snapshot' && method === 'POST') {
      const row = JSON.parse(init.body);
      fn.snapshots.set(`${row.entry_id}:${row.gw}`, row);
      return new Response(null, { status: 201 });
    }
    throw new Error(`Unexpected database request: ${method} ${url}`);
  }

  const context = vm.createContext({
    Response,
    console,
    webpush: {
      setVapidDetails() {},
      async sendNotification(subscription, body, options) {
        const { device, fails } = subscription;
        if (fails) throw Object.assign(new Error('push failed'), { statusCode: fails });
        fn.sent.push({ device, options: { ...options }, ...JSON.parse(body) });
        return { statusCode: 201 };
      }
    },
    fetch: async (address, init = {}) => {
      const url = new URL(address);
      fn.requests.push(`${init.method ?? 'GET'} ${url.pathname}`);
      if (url.host === 'database.test') return database(url, init);
      const entry = url.pathname.match(/^\/api\/league\/\d+\/live\/(\d+)$/)?.[1];
      if (url.host !== 'app.test' || !entry) throw new Error(`Unexpected request: ${url}`);
      return fn.live[entry] ? json(fn.live[entry]) : new Response('{}', { status: 500 });
    },
    Deno: {
      env: {
        get: (name) =>
          ({ APP_BASE_URL: 'https://app.test', SUPABASE_URL: 'https://database.test', PUSH_FN_SECRET: secret })[name] ?? 'x'
      },
      serve: (h) => (handler = h)
    }
  });
  script.runInContext(context);

  fn.call = (headers = { 'x-push-secret': SECRET }) => handler(new Request('https://function.test/', { headers }));
  fn.poll = async () => {
    const res = await fn.call();
    assert.equal(res.status, 200);
    fn.sent = [];
    return (await res.json()).summary;
  };
  /** One poll, and the notifications it sent. */
  fn.pollForSent = async () => {
    fn.sent = [];
    assert.equal((await fn.call()).status, 200);
    return fn.sent;
  };
  return fn;
}

const player = (fields = {}) => ({
  id: 1, name: 'Fenley', team: 'ARS', team_name: 'Arsenal', position: 'MID', opponent: 'CHE', opponent_label: 'CHE (H)',
  goals: 0, assists: 0, clean_sheet: 0, goals_conceded: 0, yellow_cards: 0, red_cards: 0, own_goals: 0,
  penalties_saved: 0, penalties_missed: 0, saves: 0, defensive_contribution: 0, bonus: 0, bps: 0, minutes: 30,
  fixture_finished_all: false,
  ...fields
});
const LIVE = { has_fixtures_scheduled: true, live: true, all_finished: false };
const FINISHED = { has_fixtures_scheduled: true, live: false, all_finished: true };
const payload = (players, { status = LIVE, bench = [], entry = ENTRY } = {}) => ({
  current_gw: GW, entry_id: entry, starting_xi: players, bench, live_status: status
});
const subscription = (device, fields = {}) => ({
  id: `sub-${device}`, league_id: LEAGUE, entry_id: ENTRY, subscription: { device, ...(fields.fails && { fails: fields.fails }) }, ...fields
});

/** The notifications for one player's stats going from `before` to `after` between two polls. */
async function eventsFor(before, after, { status } = {}) {
  const fn = startFunction({ subscriptions: [subscription('phone')] });
  const list = (x) => (Array.isArray(x) ? x : [x]).map(player);
  fn.live[ENTRY] = payload(list(before));
  await fn.poll();
  fn.live[ENTRY] = payload(list(after), { status });
  return fn.pollForSent();
}
const titles = (events) => events.map((e) => e.title);

describe('which changes are notified', { skip }, () => {
  test('a goal, with scorer, club and opponent', async () => {
    const events = await eventsFor({}, { goals: 1 });
    assert.equal(events.length, 1);
    assert.equal(events[0].title, '⚽ Goal!');
    assert.equal(events[0].body, 'Fenley (ARS) scored vs CHE');
    assert.deepEqual(events[0].data, { url: '/#live' });
  });

  for (const [what, before, after, title] of [
    ['an assist', {}, { assists: 1 }, '🅰️ Assist'],
    ['a yellow card', {}, { yellow_cards: 1 }, '🟨 Yellow card'],
    ['a red card', {}, { red_cards: 1 }, '🟥 Red card'],
    ['an own goal', {}, { own_goals: 1 }, '😱 Own goal'],
    ['a missed penalty', {}, { penalties_missed: 1 }, '❌ Penalty missed'],
    ['a saved penalty', { position: 'GK' }, { position: 'GK', penalties_saved: 1 }, '🧤 Penalty saved!'],
    ['a third save', { position: 'GK', saves: 2 }, { position: 'GK', saves: 3 }, '🧤 Save points']
  ]) {
    test(what, async () => {
      assert.deepEqual(titles(await eventsFor(before, after)), [title]);
    });
  }

  for (const [what, before, after] of [
    ['no change', { goals: 1 }, { goals: 1 }],
    ['a goal taken away again', { goals: 1 }, { goals: 0 }],
    ['saves between two save points', { position: 'GK', saves: 3 }, { position: 'GK', saves: 5 }],
    ['minutes, bonus and bonus points system', { minutes: 59 }, { minutes: 61, bonus: 3, bps: 40 }]
  ]) {
    test(`nothing for ${what}`, async () => {
      assert.deepEqual(await eventsFor(before, after), []);
    });
  }

  test('defensive contribution from 10 for defenders and from 12 for midfielders and forwards', async () => {
    const reaches = async (position, from, to) =>
      titles(await eventsFor({ position, defensive_contribution: from }, { position, defensive_contribution: to })).length === 1;
    assert.equal(await reaches('DEF', 8, 9), false);
    assert.equal(await reaches('DEF', 9, 10), true);
    assert.equal(await reaches('DEF', 10, 15), false, 'only once');
    for (const position of ['MID', 'FWD']) {
      assert.equal(await reaches(position, 9, 11), false, position);
      assert.equal(await reaches(position, 11, 12), true, position);
    }
    assert.equal(await reaches('GK', 0, 30), false);
  });

  test('a clean sheet at the final whistle, for goalkeepers and defenders only', async () => {
    const before = ['GK', 'DEF', 'MID'].map((position, id) => ({ id, name: position, position, clean_sheet: 1, minutes: 80 }));
    const after = before.map((p) => ({ ...p, minutes: 90, fixture_finished_all: true }));
    const events = await eventsFor(before, after);
    assert.deepEqual(events.map((e) => `${e.title} ${e.body}`), ['🧤 Clean sheet GK (ARS) +4', '🧤 Clean sheet DEF (ARS) +4']);
  });

  test('a lost clean sheet once per club, naming every defender on the pitch', async () => {
    const before = [
      { id: 1, name: 'Keeper', position: 'GK' },
      { id: 2, name: 'Back', position: 'DEF' },
      { id: 3, name: 'Unused', position: 'DEF', minutes: 0 },
      { id: 4, name: 'Winger', position: 'MID' }
    ];
    const events = await eventsFor(before, before.map((p) => ({ ...p, goals_conceded: 1 })));
    assert.deepEqual(events.map((e) => `${e.title} ${e.body}`), ['🥅 Clean sheet gone CHE scored - Arsenal (Keeper, Back)']);
  });

  test('every second goal conceded costs a point', async () => {
    const conceding = async (from, to) =>
      titles(await eventsFor({ position: 'DEF', goals_conceded: from }, { position: 'DEF', goals_conceded: to }));
    assert.deepEqual(await conceding(1, 2), ['🥅 Goal conceded']);
    assert.deepEqual(await conceding(2, 3), []);
    assert.deepEqual(await conceding(0, 1), ['🥅 Clean sheet gone']);
    assert.deepEqual(await conceding(3, 4), ['🥅 Goal conceded']);
  });

  test('two goals conceded between two polls report the lost point as well', async () => {
    const events = await eventsFor({ position: 'DEF' }, { position: 'DEF', goals_conceded: 2 });
    assert.deepEqual(titles(events).sort(), ['🥅 Clean sheet gone', '🥅 Goal conceded']);
  });

  test('a player on the bench counts too', async () => {
    const fn = startFunction({ subscriptions: [subscription('phone')] });
    fn.live[ENTRY] = payload([player()], { bench: [player({ id: 2, name: 'Sub' })] });
    await fn.poll();
    fn.live[ENTRY] = payload([player()], { bench: [player({ id: 2, name: 'Sub', goals: 1 })] });
    assert.deepEqual((await fn.pollForSent()).map((e) => e.body), ['Sub (ARS) scored vs CHE']);
  });

  test('the tag tells the second goal from the first and stays the same when repeated', async () => {
    const tag = async (from, to) => (await eventsFor({ goals: from }, { goals: to }))[0].tag;
    assert.equal(await tag(0, 1), `${ENTRY}:${GW}:goal:1:1`);
    assert.equal(await tag(1, 2), `${ENTRY}:${GW}:goal:1:2`);
  });
});

describe('when it notifies', { skip }, () => {
  test('the first look at a gameweek is stored without sending anything', async () => {
    const fn = startFunction({ subscriptions: [subscription('phone')], live: { [ENTRY]: payload([player({ goals: 2 })]) } });
    assert.deepEqual(await fn.pollForSent(), []);
    assert.equal(fn.snapshots.get(`${ENTRY}:${GW}`).players[1].goals, 2);
    assert.equal(fn.snapshots.get(`${ENTRY}:${GW}`).finalized, false);
  });

  test('each change is sent once', async () => {
    const fn = startFunction({ subscriptions: [subscription('phone')], live: { [ENTRY]: payload([player()]) } });
    await fn.poll();
    fn.live[ENTRY] = payload([player({ goals: 1 })]);
    assert.equal((await fn.pollForSent()).length, 1);
    assert.equal((await fn.pollForSent()).length, 0);
  });

  test('nothing between matches, not even a stored snapshot', async () => {
    const idle = { has_fixtures_scheduled: true, live: false, all_finished: false };
    for (const status of [idle, { ...idle, has_fixtures_scheduled: false }]) {
      const fn = startFunction({ subscriptions: [subscription('phone')], live: { [ENTRY]: payload([player()], { status }) } });
      await fn.poll();
      assert.equal(fn.snapshots.size, 0);
    }
  });

  test('one last pass when all matches are over, then silence', async () => {
    const fn = startFunction({ subscriptions: [subscription('phone')], live: { [ENTRY]: payload([player({ position: 'GK' })]) } });
    await fn.poll();
    const over = { position: 'GK', clean_sheet: 1, fixture_finished_all: true };
    fn.live[ENTRY] = payload([player(over)], { status: FINISHED });
    assert.deepEqual(titles(await fn.pollForSent()), ['🧤 Clean sheet']);
    assert.equal(fn.snapshots.get(`${ENTRY}:${GW}`).finalized, true);

    fn.live[ENTRY] = payload([player({ ...over, assists: 1 })], { status: FINISHED });
    assert.deepEqual(await fn.pollForSent(), []);
  });
});

describe('who gets it', { skip }, () => {
  test('a caller without the shared secret is refused before anything is read', async () => {
    const fn = startFunction({ subscriptions: [subscription('phone')] });
    assert.equal((await fn.call({})).status, 403);
    assert.equal((await fn.call({ 'x-push-secret': 'wrong' })).status, 403);
    assert.deepEqual(fn.requests, []);
  });

  test('every device of the team, urgently and not for long', async () => {
    const fn = startFunction({ subscriptions: [subscription('phone'), subscription('tablet')], live: { [ENTRY]: payload([player()]) } });
    await fn.poll();
    fn.live[ENTRY] = payload([player({ goals: 1 })]);
    const sent = await fn.pollForSent();
    assert.deepEqual(sent.map((s) => s.device), ['phone', 'tablet']);
    assert.deepEqual(sent[0].options, { urgency: 'high', TTL: 900 });
    assert.equal(fn.requests.filter((r) => r.includes('/live/')).length, 2, 'one look at the team per poll, not one per device');
  });

  test('only devices of the team it happened to', async () => {
    const other = 3002;
    const fn = startFunction({
      subscriptions: [subscription('phone'), subscription('theirs', { entry_id: other })],
      live: { [ENTRY]: payload([player()]), [other]: payload([player({ id: 2 })], { entry: other }) }
    });
    await fn.poll();
    fn.live[other] = payload([player({ id: 2, goals: 1 })], { entry: other });
    assert.deepEqual((await fn.pollForSent()).map((s) => s.device), ['theirs']);
  });

  test('expired subscriptions (404, 410) are deleted, the others still get the message', async () => {
    const fn = startFunction({
      subscriptions: [subscription('gone', { fails: 410 }), subscription('unknown', { fails: 404 }), subscription('phone')],
      live: { [ENTRY]: payload([player()]) }
    });
    await fn.poll();
    fn.live[ENTRY] = payload([player({ goals: 1 })]);
    assert.deepEqual((await fn.pollForSent()).map((s) => s.device), ['phone']);
    assert.deepEqual(fn.subscriptions.map((s) => s.id), ['sub-phone']);
  });

  test('a push service that is only down keeps its subscription', async () => {
    const fn = startFunction({
      subscriptions: [subscription('unlucky', { fails: 500 }), subscription('phone')],
      live: { [ENTRY]: payload([player()]) }
    });
    await fn.poll();
    fn.live[ENTRY] = payload([player({ goals: 1 })]);
    assert.deepEqual((await fn.pollForSent()).map((s) => s.device), ['phone']);
    assert.equal(fn.subscriptions.length, 2);
  });

  test('a team that cannot be loaded does not hold up the next one', async () => {
    const other = 3002;
    const fn = startFunction({
      subscriptions: [subscription('phone'), subscription('theirs', { entry_id: other })],
      live: { [other]: payload([player()], { entry: other }) }
    });
    const summary = await fn.poll();
    assert.deepEqual(summary, [{ entry: ENTRY, skipped: 'live 500' }, { entry: other, seeded: true }]);
  });
});
