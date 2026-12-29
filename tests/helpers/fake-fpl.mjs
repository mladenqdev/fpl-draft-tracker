/**
 * The Premier League login service and the authenticated Draft endpoints, as
 * far as server/fpl-link.js uses them. Refresh tokens work once, like FPL's.
 * Tests change the public fields to make FPL misbehave.
 */
const CLIENT_ID = 'dd4de03c-0e01-4f7c-8d34-7a43223d2f7b';
const REDIRECT_URI = 'https://draft.premierleague.com/';

export const GOOD_CODE = 'GOODCODE1';
export const LOGIN_LIFETIME_S = 24 * 60 * 60;

const reply = (status, data) => ({ status, data });
const jwt = (claims) => `h.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.s`;

export function createFakeFpl({ entryId, picks, waivers = [] }) {
  const fpl = {
    picks,
    waivers,
    tokenLifetimeS: 3600,
    // 'opaque' or 'jwt' (carries the login's own expiry)
    refreshTokenKind: 'opaque',
    // Awaited before a refresh is answered: lets a test order a race
    beforeRefreshAnswer: async () => {},
    // Answer a write as usual without applying it
    ignoreSaves: false,
    // Apply a write, then answer 500
    failWrites: false,
    rejectWaivers: false,
    takenPlayers: [],

    calls: [],
    posts: [],
    issuedTokens: [],

    tokenCalls: () => fpl.calls.filter((c) => c.path === '/as/token').length,
    /** FPL ends the login: whatever refresh token is out there stops working. */
    endLogin: () => {
      liveRefreshTokens.clear();
    },
    /** FPL stops accepting the access token before it runs out. */
    revokeAccess: () => {
      liveAccessTokens.clear();
    },
    leakedIn: (text) => fpl.issuedTokens.filter((token) => text.includes(token)),
    handle
  };

  const liveAccessTokens = new Set();
  const liveRefreshTokens = new Set();
  let issued = 0;

  function issueTokens() {
    issued += 1;
    const access = `ACCESS-TOKEN-${issued}`;
    const iat = Math.floor(Date.now() / 1000);
    const refresh =
      fpl.refreshTokenKind === 'jwt'
        ? jwt({ iat, exp: iat + LOGIN_LIFETIME_S, sid: `session-${issued}` })
        : `REFRESH-TOKEN-${issued}`;
    liveAccessTokens.add(access);
    liveRefreshTokens.add(refresh);
    fpl.issuedTokens.push(access, refresh);
    return reply(200, {
      access_token: access,
      refresh_token: refresh,
      id_token: jwt({ iat, exp: iat + 60, auth_time: iat }),
      token_type: 'Bearer',
      expires_in: fpl.tokenLifetimeS,
      scope: 'openid'
    });
  }

  async function login(body) {
    const params = new URLSearchParams(body);
    if (params.get('client_id') !== CLIENT_ID) return reply(400, { error: 'invalid_client' });

    if (params.get('grant_type') === 'authorization_code') {
      const valid =
        params.get('code') === GOOD_CODE &&
        params.get('redirect_uri') === REDIRECT_URI &&
        params.get('code_verifier');
      return valid ? issueTokens() : reply(400, { error: 'invalid_grant' });
    }

    const accepted = liveRefreshTokens.delete(params.get('refresh_token'));
    await fpl.beforeRefreshAnswer({ accepted });
    return accepted
      ? issueTokens()
      : reply(400, { error: 'invalid_grant', error_description: 'Refresh token does not exist' });
  }

  function draft(method, path, headers, body) {
    const token = headers['X-API-Authorization']?.replace(/^Bearer /, '');
    if (!liveAccessTokens.has(token)) {
      return reply(403, { detail: 'Authentication credentials were not provided.' });
    }
    if (method === 'POST') fpl.posts.push({ path, body });

    if (path === '/bootstrap-dynamic') return reply(200, { entry: { id: entryId }, watchlist: [1, 2] });
    if (/^\/entry\/\d+\/my-team$/.test(path) && path !== `/entry/${entryId}/my-team`) {
      return reply(403, { detail: 'Not your team.' });
    }

    switch (`${method} ${path}`) {
      case `GET /entry/${entryId}/my-team`:
        return reply(200, { picks: fpl.picks });
      case `POST /entry/${entryId}/my-team`:
        if (!fpl.ignoreSaves) fpl.picks = body.picks.map((pick) => ({ ...pick }));
        return reply(200, { picks: body.picks });
      case `GET /draft/entry/${entryId}/transactions`:
        return reply(200, { picks: fpl.picks, waivers: fpl.waivers, watchlist: [5, 6], trades: [] });
      case `POST /draft/entry/${entryId}/waivers`:
        if (fpl.rejectWaivers) return reply(400, { detail: 'Waivers are locked.' });
        if (!fpl.ignoreSaves) fpl.waivers = body.map((claim, i) => ({ ...claim, id: 100 + i }));
        return fpl.failWrites ? reply(500, {}) : reply(201, fpl.waivers);
      case `POST /draft/entry/${entryId}/free-agency`: {
        const [swap] = body;
        if (fpl.takenPlayers.includes(swap.element_in)) {
          return reply(400, { errors: [{ element_in: [`Element ${swap.element_in} is not available`] }] });
        }
        const swapped = fpl.picks.map((pick) =>
          pick.element === swap.element_out ? { ...pick, element: swap.element_in } : pick
        );
        if (!fpl.ignoreSaves) fpl.picks = swapped;
        return reply(201, { picks: swapped, element_league_status: [] });
      }
      default:
        return undefined;
    }
  }

  async function handle({ method, url, headers, body }) {
    const { host, pathname } = new URL(url);
    const path = pathname.replace(/^\/api/, '');
    fpl.calls.push({ method, path });
    if (host === 'account.premierleague.com' && path === '/as/token') return login(body);
    if (host === 'draft.premierleague.com') return draft(method, path, headers, body);
    return undefined;
  }

  return fpl;
}
