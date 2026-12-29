/**
 * Everything a Connect FPL test needs, fresh for each test: a league, a fake
 * FPL, an empty token store and the real router behind a local HTTP server.
 *
 * Element ids say the position: 1-3 GKP, 11-16 DEF, 21-26 MID, 31-34 FWD.
 * All play for ARS. The manager holds 1, 11-14, 21-24, 31, 32 and on the
 * bench 2, 15, 25, 33. Free: 3, 16, 26, 34.
 */
import { LEAGUE_ID, LINK_STORE, importServer } from './env.mjs';
import { listen, serveUpstream } from './network.mjs';
import { GOOD_CODE, createFakeFpl } from './fake-fpl.mjs';
import { installClock } from './clock.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import express from 'express';

const { createFplLinkRouter, fplLinkPublicConfig } = await importServer('fpl-link.js');
const secondInstance = await importServer('fpl-link.js', { instance: 'b' });
const { cache } = await importServer('cache.js');

export { fplLinkPublicConfig };
export const ENTRY = 1001;
export const NOW = '2026-12-22T12:00:00Z';
export const WAIVERS_TIME = '2026-12-25T11:00:00Z';
export const DEADLINE = '2026-12-26T11:00:00Z';
export const VERIFIER = 'v'.repeat(64);
export const UNKNOWN_KEY = 'x'.repeat(43);
export const STARTING = [1, 11, 12, 13, 14, 21, 22, 23, 24, 31, 32];
export const BENCH = [2, 15, 25, 33];

const ids = { 1: [1, 2, 3], 2: [11, 12, 13, 14, 15, 16], 3: [21, 22, 23, 24, 25, 26], 4: [31, 32, 33, 34] };

function createLeague(fpl) {
  const league = {
    game: {
      current_event: 16,
      current_event_finished: true,
      next_event: 17,
      processing_status: 'n',
      waivers_processed: false
    },
    transactionMode: 'waivers',
    elements: Object.entries(ids).flatMap(([type, list]) =>
      list.map((id) => ({
        id,
        code: 1000 + id,
        web_name: `P${id}`,
        first_name: 'F',
        second_name: `L${id}`,
        element_type: Number(type),
        team: 1,
        total_points: id,
        form: '2.5',
        ep_next: null,
        status: 'a',
        news: '',
        chance_of_playing_next_round: null
      }))
    ),
    fixtures: [
      { event: 16, team_h: 1, team_a: 4, kickoff_time: '2026-12-20T15:00:00Z' },
      { event: 17, team_h: 3, team_a: 1, kickoff_time: '2026-12-29T15:00:00Z' },
      { event: 17, team_h: 1, team_a: 2, kickoff_time: '2026-12-26T15:00:00Z' },
      { event: 18, team_h: 4, team_a: 1, kickoff_time: '2027-01-02T15:00:00Z' }
    ],
    fixturesDown: false,
    epByCode: { 1016: 5.5 },
    // Players in nobody's squad that FPL has not released yet
    locked: []
  };

  league.client = {
    getLeagueDetails: async () => ({
      league: { transaction_mode: league.transactionMode },
      league_entries: [
        { entry_id: 1002, entry_name: 'Second FC', waiver_pick: 1 },
        { entry_id: ENTRY, entry_name: 'First FC', waiver_pick: 3 },
        { entry_id: 1003, entry_name: 'Third FC', waiver_pick: 2 }
      ]
    }),
    getGameStatus: async () => ({ ...league.game }),
    getBootstrapStatic: async () => ({
      elements: league.elements,
      events: { data: [{ id: 17, deadline_time: DEADLINE, waivers_time: WAIVERS_TIME }] },
      settings: {
        squad: {
          min_play_GKP: 1, max_play_GKP: 1,
          min_play_DEF: 3, max_play_DEF: 5,
          min_play_MID: 2, max_play_MID: 5,
          min_play_FWD: 1, max_play_FWD: 3
        }
      }
    }),
    getPlayersMap: async () => Object.fromEntries(league.elements.map((p) => [p.id, p])),
    getTeamsMap: async () => ({
      1: { short_name: 'ARS' }, 2: { short_name: 'CHE' }, 3: { short_name: 'LIV' }, 4: { short_name: 'EVE' }
    }),
    getFixtures: async () => {
      if (league.fixturesDown) throw new Error('fixtures down');
      return league.fixtures;
    },
    getEpNextByCode: async () => league.epByCode,
    getElementStatus: async () => ({
      element_status: league.elements.map(({ id }) => {
        const owned = fpl.picks.some((pick) => pick.element === id);
        return { element: id, owner: owned ? ENTRY : null, status: owned ? 'o' : league.locked.includes(id) ? 'w' : 'a' };
      })
    })
  };
  return league;
}

export async function createLinkWorld(t, { alsoServe } = {}) {
  fs.rmSync(LINK_STORE, { force: true });
  cache.flush();
  const clock = installClock(t, NOW);

  const fpl = createFakeFpl({
    entryId: ENTRY,
    picks: [...STARTING, ...BENCH].map((element, i) => ({
      element,
      position: i + 1,
      is_captain: false,
      is_vice_captain: false
    })),
    waivers: [{ id: 9, element_in: 26, element_out: 25, priority: 1 }]
  });
  const league = createLeague(fpl);
  serveUpstream(t, async (request) => (await alsoServe?.(request)) ?? fpl.handle(request));

  const passThrough = (req, res, next) => next();
  const start = (createRouter) =>
    listen(
      t,
      express().use(createRouter({ client: league.client, connectLimiter: passThrough, writeLimiter: passThrough }))
    );
  const api = await start(createFplLinkRouter);

  const connectWith = (fields = {}) =>
    api.post('/connect', {
      url: `https://draft.premierleague.com/#code=${GOOD_CODE}&state=x`,
      verifier: VERIFIER,
      league_id: String(LEAGUE_ID),
      ...fields
    });

  return {
    ...api,
    clock,
    fpl,
    league,
    connectWith,
    async connect() {
      const res = await connectWith({ entry_id: ENTRY });
      assert.equal(res.status, 200, `connect failed: ${JSON.stringify(res.body)}`);
      return res.body.key;
    },
    /** Another serverless instance: same token store, separate memory. */
    startSecondInstance: () => start(secondInstance.createFplLinkRouter),
    storeText: () => fs.readFileSync(LINK_STORE, 'utf8'),
    store: () => JSON.parse(fs.readFileSync(LINK_STORE, 'utf8'))
  };
}

export function assertRefused(res, status, code, message) {
  assert.equal(res.status, status, `status, body: ${JSON.stringify(res.body)}`);
  assert.equal(res.body.code, code, 'error code');
  if (message) assert.match(res.body.error, message);
}
