/**
 * FPL account link ("Connect FPL").
 *
 * Lets a manager link their real FPL Draft account so the tracker can act
 * on their team. It rides the Premier League's own OAuth login: the browser
 * sends the user through the authorize endpoint as the official Draft web
 * app (a public PKCE client, no secret), the user pastes back the address
 * FPL lands on, and this module exchanges the code in it for tokens.
 *
 * Tokens never reach the browser. They are stored AES-256-GCM encrypted
 * under a key derived from BOTH the server secret and a random link key
 * that only the browser holds, so neither a database leak nor the server
 * secret alone is enough to read them.
 *
 * Unofficial: nothing here is a documented API, the Premier League can
 * change any of it without notice.
 */
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import express from 'express';
import axios from 'axios';
import { config } from './config.js';
import { supabaseRest } from './supabase.js';
import { cache } from './cache.js';

const AUTH_BASE = 'https://account.premierleague.com/as';
const CLIENT_ID = 'dd4de03c-0e01-4f7c-8d34-7a43223d2f7b';
const REDIRECT_URI = 'https://draft.premierleague.com/';
const SCOPE = 'openid profile email offline_access';
const USER_AGENT = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)';

const REFRESH_MARGIN_MS = 90 * 1000;
// How long a refused refresh waits for a parallel refresh to store its tokens
const REFRESH_RACE_GRACE_MS = 800;
const STORE_RETRY_WAITS_MS = [300, 900];
const MAX_ENTRIES_PROBED = 24;
const MAX_CLAIMS = 30;
const POSITION_SHORT = { 1: 'GKP', 2: 'DEF', 3: 'MID', 4: 'FWD' };
// Used only if bootstrap-static stops shipping settings.squad
const DEFAULT_SQUAD_RULES = {
  min_play_GKP: 1, max_play_GKP: 1,
  min_play_DEF: 3, max_play_DEF: 5,
  min_play_MID: 2, max_play_MID: 5,
  min_play_FWD: 1, max_play_FWD: 3
};

const isLocalDev = process.env.VERCEL !== '1';
const rootDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const DEV_STORE_PATH =
  process.env.FPL_LINK_STORE_FILE || path.join(rootDir, '.fpl-link.local.json');

class LinkError extends Error {
  constructor(status, code, message, diagnostics) {
    super(message);
    this.status = status;
    this.code = code;
    this.diagnostics = diagnostics;
  }
}

// ============== STORAGE ==============
// Production keeps links in Supabase (Vercel has no writable disk and its
// memory does not survive between invocations). Local dev without Supabase
// env falls back to a gitignored file so the flow works with zero setup.

function storeKind() {
  if (config.FPL_LINK_SECRET.length >= 32 && config.pushConfigured()) return 'supabase';
  return isLocalDev ? 'file' : null;
}

// Only a missing file counts as empty. A file that exists but cannot be
// read or parsed throws, so nothing ever overwrites it with a blank store.
function readDevFile() {
  let raw;
  try {
    raw = fs.readFileSync(DEV_STORE_PATH, 'utf8');
  } catch (e) {
    if (e.code === 'ENOENT') return { secret: null, links: {}, events: [] };
    throw e;
  }
  const data = JSON.parse(raw);
  return { secret: data.secret || null, links: data.links || {}, events: data.events || [] };
}

// Written whole and renamed into place, so a second local process never
// reads half a file
function writeDevFile(data) {
  const tmp = `${DEV_STORE_PATH}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, DEV_STORE_PATH);
}

// Local dev keeps a short history of each login next to the links (times and
// FPL's stated reasons, never tokens): it is the only record of how long an
// FPL login really lasts and why it ended.
function recordEvent(type, facts) {
  if (storeKind() !== 'file') return;
  try {
    const data = readDevFile();
    data.events = [...data.events, { type, at: new Date().toISOString(), ...facts }].slice(-100);
    writeDevFile(data);
  } catch (e) {
    console.error('fpl-link could not record event:', e.message);
  }
}

function serverSecret() {
  if (storeKind() === 'supabase') return config.FPL_LINK_SECRET;
  const data = readDevFile();
  if (!data.secret) {
    data.secret = crypto.randomBytes(32).toString('base64url');
    writeDevFile(data);
  }
  return data.secret;
}

// Storage failures are ours, not FPL's: say so, and keep Supabase's reason
// in the log
async function linkTable(pathAndQuery, options) {
  try {
    return await supabaseRest(pathAndQuery, options);
  } catch (e) {
    console.error(
      'fpl-link storage error:',
      e.response?.status ?? e.code ?? '',
      JSON.stringify(e.response?.data ?? e.message)
    );
    throw new LinkError(503, 'storage', 'The tracker could not reach its storage for FPL links. Try again later.');
  }
}

const store = {
  async get(keyHash) {
    if (storeKind() === 'supabase') {
      const res = await linkTable(`fpl_links?key_hash=eq.${keyHash}&select=entry_id,sealed,updated_at`);
      return res.data?.[0] || null;
    }
    return readDevFile().links[keyHash] || null;
  },

  // Answers the row's new version, for store.delete
  async put(keyHash, entryId, sealed) {
    const row = { entry_id: entryId, sealed, updated_at: new Date().toISOString() };
    if (storeKind() === 'supabase') {
      await linkTable('fpl_links?on_conflict=key_hash', {
        method: 'POST',
        body: { key_hash: keyHash, ...row }
      });
      return row.updated_at;
    }
    const data = readDevFile();
    data.links[keyHash] = row;
    writeDevFile(data);
    return row.updated_at;
  },

  // With a version, removes the row only if nobody has rewritten it since
  async delete(keyHash, version) {
    if (storeKind() === 'supabase') {
      const unchanged = version ? `&updated_at=eq.${encodeURIComponent(version)}` : '';
      await linkTable(`fpl_links?key_hash=eq.${keyHash}${unchanged}`, { method: 'DELETE' });
      return;
    }
    const data = readDevFile();
    const row = data.links[keyHash];
    if (!row || (version && row.updated_at !== version)) return;
    delete data.links[keyHash];
    writeDevFile(data);
  }
};

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// ============== ENCRYPTION ==============

const hashKey = (linkKey) => crypto.createHash('sha256').update(linkKey).digest('hex');

const aesKey = (linkKey) =>
  crypto.createHmac('sha256', serverSecret()).update(linkKey).digest();

function seal(linkKey, payload) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', aesKey(linkKey), iv);
  const body = Buffer.concat([cipher.update(JSON.stringify(payload), 'utf8'), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), body]).toString('base64url');
}

function unseal(linkKey, sealed) {
  const raw = Buffer.from(sealed, 'base64url');
  const decipher = crypto.createDecipheriv('aes-256-gcm', aesKey(linkKey), raw.subarray(0, 12));
  decipher.setAuthTag(raw.subarray(12, 28));
  const body = Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]);
  return JSON.parse(body.toString('utf8'));
}

// ============== UPSTREAM ==============

async function tokenRequest(params) {
  let res;
  try {
    res = await axios.post(
      `${AUTH_BASE}/token`,
      new URLSearchParams({ client_id: CLIENT_ID, ...params }).toString(),
      {
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          Accept: 'application/json',
          'User-Agent': USER_AGENT
        },
        timeout: 15000,
        validateStatus: () => true
      }
    );
  } catch (e) {
    console.error('fpl-link token request error:', e.code || e.message);
    throw new LinkError(502, 'upstream', 'Could not reach the FPL login service. Try again.');
  }
  if (res.status === 200 && res.data?.access_token) return res.data;

  const body = res.data && typeof res.data === 'object' ? res.data : {};
  const oauthError = body.error || null;
  const oauthDescription =
    typeof body.error_description === 'string' ? body.error_description.slice(0, 300) : null;
  // Never log the response body wholesale - on success it holds tokens
  console.error('fpl-link token request refused:', res.status, oauthError, oauthDescription);
  const err = new LinkError(502, 'upstream', `The FPL login service refused the request (${res.status}).`);
  err.oauthError = oauthError;
  err.oauthDescription = oauthDescription;
  throw err;
}

// Lifetime facts from a token that happens to be a JWT (claim names and
// timestamps only, never the token). Tells how long a login can live.
function describeToken(token) {
  if (typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 3) return { jwt: false, length: token.length };
  try {
    const claims = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
    return {
      jwt: true,
      claims: Object.keys(claims),
      iat: claims.iat ?? null,
      exp: claims.exp ?? null,
      lifetime_s: claims.exp && claims.iat ? claims.exp - claims.iat : null,
      auth_time: claims.auth_time ?? null,
      has_session: 'sid' in claims
    };
  } catch {
    return { jwt: false, length: token.length };
  }
}

function tokensFromResponse(data, previous) {
  const refreshInfo = describeToken(data.refresh_token);
  return {
    access_token: data.access_token,
    refresh_token: data.refresh_token || previous?.refresh_token || null,
    expires_at: Date.now() + (Number(data.expires_in) || 300) * 1000,
    connected_at: previous?.connected_at || new Date().toISOString(),
    refresh_count: previous ? previous.refresh_count + 1 : 0,
    refreshed_at: previous ? new Date().toISOString() : null,
    // When the login itself runs out, if the refresh token says so
    refresh_expires_at: refreshInfo?.exp
      ? new Date(refreshInfo.exp * 1000).toISOString()
      : data.refresh_token
        ? null
        : previous?.refresh_expires_at ?? null,
    token_info: {
      access: describeToken(data.access_token),
      refresh: refreshInfo,
      id: describeToken(data.id_token),
      response_keys: Object.keys(data)
    },
    // Spike diagnostics: how long tokens live and whether refresh tokens rotate
    expires_in: Number(data.expires_in) || null,
    scope: data.scope || null,
    refresh_rotated: previous
      ? !!data.refresh_token && data.refresh_token !== previous.refresh_token
      : null
  };
}

async function draftRequest(accessToken, method, pathname, body) {
  try {
    return await axios({
      url: `${config.API_BASE_URL}${pathname}`,
      method,
      data: body,
      headers: {
        'X-API-Authorization': `Bearer ${accessToken}`,
        Accept: 'application/json',
        'User-Agent': USER_AGENT
      },
      timeout: 15000,
      validateStatus: () => true
    });
  } catch (e) {
    console.error('fpl-link draft request error:', pathname, e.code || e.message);
    throw new LinkError(502, 'upstream', 'Could not reach FPL. Try again.');
  }
}

// ============== CONNECT ==============

function parseCode(input) {
  const text = typeof input === 'string' ? input.trim() : '';
  if (!text) throw new LinkError(400, 'bad_request', 'Paste the address from FPL first.');

  if (/[#?&]error=/.test(text)) {
    throw new LinkError(
      400,
      'bad_code',
      'FPL did not hand out a code. Log in on FPL Draft first (step 1), then get a new code.'
    );
  }
  const match = text.match(/[#?&]code=([^&#\s]+)/);
  if (!match && /^https?:\/\//i.test(text)) {
    throw new LinkError(
      400,
      'bad_code',
      'That address has no code in it. Tap Get your code and copy the address FPL lands on.'
    );
  }
  let code = match ? match[1] : text;
  try {
    code = decodeURIComponent(code);
  } catch {
    // keep the raw value, the token endpoint will judge it
  }
  if (/\s/.test(code) || code.length < 8 || code.length > 4096) {
    throw new LinkError(400, 'bad_request', 'That does not look like an address from FPL.');
  }
  return code;
}

// Which team did this login come from? Ask FPL for my-team on the league's
// entries: it only answers for the entry the token owns.
async function findEntry(accessToken, leagueId, entryHint, client) {
  const details = await client.getLeagueDetails(leagueId);
  const entries = (details.league_entries || []).filter((e) => e.entry_id);
  const ordered = [
    ...entries.filter((e) => e.entry_id === entryHint),
    ...entries.filter((e) => e.entry_id !== entryHint)
  ].slice(0, MAX_ENTRIES_PROBED);

  const probes = [];
  for (const entry of ordered) {
    const res = await draftRequest(accessToken, 'GET', `/entry/${entry.entry_id}/my-team`);
    probes.push({ entry_id: entry.entry_id, status: res.status });
    if (res.status === 200 && Array.isArray(res.data?.picks)) {
      return { entry, probes };
    }
  }
  return { entry: null, probes };
}

// Key names only (never values): shows what the authenticated bootstrap
// offers, so entry discovery can be simplified once the shape is known.
async function describeBootstrapDynamic(accessToken) {
  try {
    const res = await draftRequest(accessToken, 'GET', '/bootstrap-dynamic');
    if (res.status !== 200 || !res.data || typeof res.data !== 'object') {
      return { status: res.status };
    }
    const keys = {};
    for (const [name, value] of Object.entries(res.data)) {
      if (Array.isArray(value)) {
        const first = value[0];
        keys[name] = {
          array: value.length,
          item_keys: first && typeof first === 'object' ? Object.keys(first) : typeof first
        };
      } else if (value && typeof value === 'object') {
        keys[name] = Object.keys(value);
      } else {
        keys[name] = typeof value;
      }
    }
    return { status: 200, keys };
  } catch {
    return { status: 'error' };
  }
}

async function connect({ url, verifier, leagueId, entryHint }, client) {
  if (String(leagueId) !== String(config.LEAGUE_ID)) {
    throw new LinkError(400, 'bad_request', 'Connecting to FPL is only available in the home league.');
  }
  if (typeof verifier !== 'string' || !/^[A-Za-z0-9\-._~]{43,128}$/.test(verifier)) {
    throw new LinkError(400, 'bad_request', 'This page lost its login state. Tap Get your code again.');
  }
  const code = parseCode(url);

  // The code works once: find out that storage is unreachable before
  // spending it, not after
  const linkKey = crypto.randomBytes(32).toString('base64url');
  await store.get(hashKey(linkKey));

  let data;
  try {
    data = await tokenRequest({
      grant_type: 'authorization_code',
      code,
      redirect_uri: REDIRECT_URI,
      code_verifier: verifier
    });
  } catch (e) {
    if (e.oauthError === 'invalid_grant') {
      throw new LinkError(
        400,
        'bad_code',
        'That code has expired or was already used. Tap Get your code again and paste the new address within a minute.'
      );
    }
    throw e;
  }
  const tokens = tokensFromResponse(data, null);

  const { entry, probes } = await findEntry(tokens.access_token, parseInt(leagueId, 10), entryHint, client);
  const diagnostics = {
    token: {
      expires_in: tokens.expires_in,
      scope: tokens.scope,
      has_refresh_token: !!tokens.refresh_token,
      has_id_token: !!data.id_token,
      token_type: data.token_type || null,
      ...tokens.token_info
    },
    probes,
    bootstrap_dynamic: await describeBootstrapDynamic(tokens.access_token)
  };
  if (!entry) {
    throw new LinkError(
      404,
      'no_entry',
      'That FPL account has no team in this league.',
      diagnostics
    );
  }

  await store.put(hashKey(linkKey), entry.entry_id, seal(linkKey, tokens));
  console.log('fpl-link connected entry', entry.entry_id);
  recordEvent('connect', { entry: entry.entry_id, token: diagnostics.token });
  return {
    key: linkKey,
    entry_id: entry.entry_id,
    entry_name: entry.entry_name || null,
    diagnostics
  };
}

// ============== LINKED CALLS ==============

const refreshesInFlight = new Map();

async function loadLink(linkKey) {
  if (typeof linkKey !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(linkKey)) {
    throw new LinkError(401, 'link_invalid', 'This device is not connected to FPL.');
  }
  const keyHash = hashKey(linkKey);
  const row = await store.get(keyHash);
  if (!row) {
    throw new LinkError(401, 'link_invalid', 'This device is no longer connected to FPL. Connect again.');
  }
  let tokens;
  try {
    tokens = unseal(linkKey, row.sealed);
  } catch {
    throw new LinkError(401, 'link_invalid', 'This device is no longer connected to FPL. Connect again.');
  }
  return { keyHash, entryId: row.entry_id, tokens, sealed: row.sealed, version: row.updated_at ?? null };
}

// FPL's login service lets a refresh token be used once. If another request
// (or another serverless instance) refreshed after this one loaded the link,
// the stored tokens are the live ones and the ones in hand are spent.
async function newerStoredTokens(linkKey, link) {
  const row = await store.get(link.keyHash).catch(() => null);
  if (!row || row.sealed === link.sealed) return null;
  try {
    const tokens = unseal(linkKey, row.sealed);
    link.sealed = row.sealed;
    link.version = row.updated_at ?? null;
    return tokens;
  } catch {
    return null;
  }
}

// Concurrent calls on one instance share a single refresh: if FPL rotates
// refresh tokens, a second parallel refresh would burn the link.
function refreshTokens(linkKey, link) {
  const running = refreshesInFlight.get(link.keyHash);
  if (running) return running;

  const hours = (from) =>
    from ? Math.round((Date.now() - new Date(from).getTime()) / 360000) / 10 : null;

  const run = (async () => {
    const stored = await newerStoredTokens(linkKey, link);
    if (stored && stored.expires_at - Date.now() > REFRESH_MARGIN_MS) return stored;
    const current = stored || link.tokens;

    let data;
    try {
      data = await tokenRequest({
        grant_type: 'refresh_token',
        refresh_token: current.refresh_token
      });
    } catch (e) {
      if (e.oauthError === 'invalid_grant') {
        // Another instance may have used the same refresh token a moment
        // earlier and still be writing its new tokens
        let rescued = await newerStoredTokens(linkKey, link);
        if (!rescued) {
          await sleep(REFRESH_RACE_GRACE_MS);
          rescued = await newerStoredTokens(linkKey, link);
        }
        if (rescued && rescued.refresh_token !== current.refresh_token) return rescued;

        await store.delete(link.keyHash, link.version).catch(() => {});
        const lived = {
          reason: e.oauthDescription,
          connected_at: current.connected_at,
          hours_since_connect: hours(current.connected_at),
          last_refreshed_at: current.refreshed_at ?? null,
          hours_since_last_refresh: hours(current.refreshed_at ?? current.connected_at),
          refresh_count: current.refresh_count,
          refresh_expires_at: current.refresh_expires_at ?? null
        };
        console.error('fpl-link login ended for entry', link.entryId, JSON.stringify(lived));
        recordEvent('ended', { entry: link.entryId, ...lived });
        throw new LinkError(401, 'link_invalid', 'Your FPL login has expired. Connect again.', lived);
      }
      throw e;
    }
    const tokens = tokensFromResponse(data, current);
    const sealed = seal(linkKey, tokens);
    // FPL has already swapped the refresh token, so losing this write ends
    // the login at the next refresh. Retry, and still serve this request.
    for (let attempt = 0; ; attempt++) {
      try {
        link.version = await store.put(link.keyHash, link.entryId, sealed);
        link.sealed = sealed;
        break;
      } catch (e) {
        if (attempt === STORE_RETRY_WAITS_MS.length) {
          console.error('fpl-link could not store refreshed tokens for entry', link.entryId);
          break;
        }
        await sleep(STORE_RETRY_WAITS_MS[attempt]);
      }
    }
    recordEvent('refresh', {
      entry: link.entryId,
      refresh_count: tokens.refresh_count,
      rotated: tokens.refresh_rotated,
      hours_since_connect: hours(tokens.connected_at),
      hours_since_previous: hours(current.refreshed_at ?? current.connected_at),
      login_expires_at: tokens.refresh_expires_at
    });
    return tokens;
  })().finally(() => refreshesInFlight.delete(link.keyHash));

  refreshesInFlight.set(link.keyHash, run);
  return run;
}

// One linked operation: loads the link once, refreshes when needed, and
// lets the caller make several FPL calls on the same token.
async function openLink(linkKey) {
  const link = await loadLink(linkKey);
  let refreshed = false;
  const refresh = async () => {
    link.tokens = await refreshTokens(linkKey, link);
    refreshed = true;
  };

  if (link.tokens.expires_at - Date.now() < REFRESH_MARGIN_MS) {
    if (!link.tokens.refresh_token) {
      throw new LinkError(401, 'link_invalid', 'Your FPL login has expired. Connect again.');
    }
    await refresh();
  }

  return {
    entryId: link.entryId,
    async request(method, pathname, body) {
      let res = await draftRequest(link.tokens.access_token, method, pathname, body);
      if ([401, 403].includes(res.status) && !refreshed && link.tokens.refresh_token) {
        await refresh();
        res = await draftRequest(link.tokens.access_token, method, pathname, body);
      }
      return res;
    },
    linkStatus() {
      return {
        connected_at: link.tokens.connected_at,
        expires_in_s: Math.max(0, Math.round((link.tokens.expires_at - Date.now()) / 1000)),
        refreshed,
        refresh_count: link.tokens.refresh_count,
        last_refreshed_at: link.tokens.refreshed_at ?? null,
        login_expires_at: link.tokens.refresh_expires_at ?? null
      };
    },
    tokenDiagnostics() {
      return {
        expires_in: link.tokens.expires_in,
        scope: link.tokens.scope,
        has_refresh_token: !!link.tokens.refresh_token,
        refresh_rotated: link.tokens.refresh_rotated,
        ...link.tokens.token_info
      };
    }
  };
}

// FPL's own words for a refused request, short enough to show a user
function upstreamDetail(data) {
  if (!data || typeof data !== 'object') return '';
  if (typeof data.detail === 'string') return data.detail.slice(0, 200);
  if (data.errors) return JSON.stringify(data.errors).slice(0, 200);
  return '';
}

function upstreamError(res, what) {
  const detail = upstreamDetail(res.data);
  console.error(`fpl-link could not ${what}:`, res.status, detail);
  return new LinkError(
    502,
    'upstream',
    `FPL refused to ${what} (${res.status})${detail ? `: ${detail}` : '.'}`,
    { status: res.status }
  );
}

const keysOf = (value) => (value && typeof value === 'object' ? Object.keys(value) : []);

// FPL answers a write with 200 or 201 (201 when it created rows, as for a
// gameweek's first waiver claim). Each write is read back afterwards anyway.
const writeAccepted = (res) => res.status >= 200 && res.status < 300;

// "EVE (A)" per team id for one gameweek, two entries in a double. Null when
// the fixture list is unavailable, so the caller can tell that from a blank.
function opponentLabels(fixtures, teams, event) {
  if (!Array.isArray(fixtures) || !event) return null;
  const mine = fixtures
    .filter((f) => f.event === event)
    .sort((a, b) => (a.kickoff_time ?? '').localeCompare(b.kickoff_time ?? ''));
  if (!mine.length) return null;
  const labels = {};
  const add = (teamId, opponentId, side) => {
    const text = `${teams[opponentId]?.short_name ?? '???'} (${side})`;
    labels[teamId] = labels[teamId] ? `${labels[teamId]}, ${text}` : text;
  };
  for (const f of mine) {
    add(f.team_h, f.team_a, 'H');
    add(f.team_a, f.team_h, 'A');
  }
  return labels;
}

async function gameContext(client) {
  const [game, bootstrap, players, teams, fixtures, epByCode] = await Promise.all([
    client.getGameStatus(),
    client.getBootstrapStatic(),
    client.getPlayersMap(),
    client.getTeamsMap(),
    client.getFixtures().catch((e) => {
      console.error('fpl-link fixtures unavailable:', e.message);
      return null;
    }),
    client.getEpNextByCode().catch(() => ({}))
  ]);
  const opponents = opponentLabels(fixtures, teams, game.next_event);
  const events = Array.isArray(bootstrap.events) ? bootstrap.events : bootstrap.events?.data ?? [];
  const next = events.find((e) => e.id === game.next_event) || null;
  const describe = (element) => {
    const player = players[element];
    return {
      element,
      code: player?.code ?? null,
      web_name: player?.web_name || `#${element}`,
      pos: POSITION_SHORT[player?.element_type] || null,
      team_short: teams[player?.team]?.short_name || null
    };
  };
  return {
    game,
    players,
    describe,
    opponentOf: (element) => (opponents ? opponents[players[element]?.team] ?? '-' : null),
    epOf: (element) => epByCode[players[element]?.code] ?? null,
    event: game.next_event ?? null,
    deadline: next?.deadline_time ?? null,
    waiversTime: next?.waivers_time ?? null,
    squadRules: { ...DEFAULT_SQUAD_RULES, ...(bootstrap.settings?.squad || {}) }
  };
}

// ============== TEAM ==============

function teamPayload(session, rawPicks, ctx, diagnostics) {
  const picks = [...rawPicks]
    .sort((a, b) => a.position - b.position)
    .map((pick) => ({
      ...ctx.describe(pick.element),
      opponent_label: ctx.opponentOf(pick.element),
      ep_next: ctx.epOf(pick.element),
      position: pick.position,
      starting: pick.position <= 11
    }));
  return {
    entry_id: session.entryId,
    event: ctx.event,
    deadline: ctx.deadline,
    picks,
    link: session.linkStatus(),
    diagnostics: { ...diagnostics, token: session.tokenDiagnostics() }
  };
}

async function fetchMyTeam(session) {
  const res = await session.request('GET', `/entry/${session.entryId}/my-team`);
  if (res.status !== 200 || !Array.isArray(res.data?.picks)) {
    throw upstreamError(res, 'load your team');
  }
  return res;
}

async function getTeam(linkKey, client) {
  const session = await openLink(linkKey);
  const [res, ctx] = await Promise.all([fetchMyTeam(session), gameContext(client)]);
  return teamPayload(session, res.data.picks, ctx, {
    my_team_keys: keysOf(res.data),
    pick_keys: keysOf(res.data.picks[0])
  });
}

const isIdList = (list, length) =>
  Array.isArray(list) &&
  list.length === length &&
  list.every((id) => Number.isInteger(id) && id > 0);

async function saveTeam(linkKey, { starting, bench }, client) {
  if (!isIdList(starting, 11) || !isIdList(bench, 4) || new Set([...starting, ...bench]).size !== 15) {
    throw new LinkError(400, 'invalid_team', 'A team is 11 starters and 4 substitutes, each player once.');
  }
  const session = await openLink(linkKey);
  const [current, ctx] = await Promise.all([fetchMyTeam(session), gameContext(client)]);

  const currentByElement = new Map(current.data.picks.map((pick) => [pick.element, pick]));
  const submitted = [...starting, ...bench];
  if (currentByElement.size !== 15 || submitted.some((id) => !currentByElement.has(id))) {
    throw new LinkError(
      409,
      'stale_team',
      'Your squad on FPL has changed since this page loaded. The team was reloaded, set it again.'
    );
  }

  const typeOf = (id) => POSITION_SHORT[ctx.players[id]?.element_type];
  if (submitted.some((id) => !typeOf(id))) {
    // A player newer than the cached bootstrap (e.g. a January signing)
    cache.del('bootstrap:static');
    throw new LinkError(502, 'upstream', 'Player data was out of date. Try again.');
  }
  const counts = { GKP: 0, DEF: 0, MID: 0, FWD: 0 };
  for (const id of starting) counts[typeOf(id)] += 1;
  for (const pos of Object.keys(counts)) {
    const min = ctx.squadRules[`min_play_${pos}`];
    const max = ctx.squadRules[`max_play_${pos}`];
    if (!(counts[pos] >= min && counts[pos] <= max)) {
      throw new LinkError(
        400,
        'invalid_team',
        `That formation is not allowed: ${counts[pos] || 0} ${pos} (needs ${min === max ? min : `${min} to ${max}`}).`
      );
    }
  }
  if (typeOf(bench[0]) !== 'GKP') {
    throw new LinkError(400, 'invalid_team', 'The first substitute must be the goalkeeper.');
  }

  // FPL keeps the XI in position-type order; the order within a line is
  // the one the client sent
  const typeRank = { GKP: 1, DEF: 2, MID: 3, FWD: 4 };
  const ordered = [
    ...starting
      .map((id, index) => ({ id, index }))
      .sort((a, b) => typeRank[typeOf(a.id)] - typeRank[typeOf(b.id)] || a.index - b.index)
      .map((x) => x.id),
    ...bench
  ];
  const picks = ordered.map((element, index) => ({
    element,
    position: index + 1,
    is_captain: !!currentByElement.get(element).is_captain,
    is_vice_captain: !!currentByElement.get(element).is_vice_captain
  }));

  const saved = await session.request('POST', `/entry/${session.entryId}/my-team`, { picks });
  if (!writeAccepted(saved)) throw upstreamError(saved, 'save your team');

  // Trust nothing: read the team back and make sure it is the one sent
  const result = (await fetchMyTeam(session)).data.picks;
  const applied = new Map(result.map((pick) => [pick.element, pick.position]));
  if (picks.some((pick) => applied.get(pick.element) !== pick.position)) {
    throw new LinkError(502, 'upstream', 'FPL answered, but the team on FPL does not match what was sent. Check it on FPL.');
  }
  console.log('fpl-link saved team for entry', session.entryId);
  return teamPayload(session, result, ctx, { save_response_keys: keysOf(saved.data) });
}

// ============== WAIVERS AND FREE AGENCY ==============

function transferMode(ctx, league) {
  if (!ctx.event || ctx.game.processing_status === 'r') return 'closed';
  // FPL moves on to the next gameweek some time after the deadline
  if (ctx.deadline && Date.now() >= new Date(ctx.deadline).getTime()) return 'closed';
  if (league?.transaction_mode && league.transaction_mode !== 'waivers') return 'free_agency';
  return ctx.game.waivers_processed ? 'free_agency' : 'waivers';
}

// The official site treats result "p" as pending and "a" as accepted; once
// waivers have run the same list holds this week's processed claims
const isPendingClaim = (w) => w.result == null || w.result === 'p';

const validClaims = (waivers) =>
  (Array.isArray(waivers) ? waivers : [])
    .filter((w) => w && Number.isInteger(w.element_in) && Number.isInteger(w.element_out))
    .sort((a, b) => (a.priority ?? 0) - (b.priority ?? 0));

const describeClaim = (w, ctx) => ({
  element_in: w.element_in,
  element_out: w.element_out,
  player_in: ctx.describe(w.element_in),
  player_out: ctx.describe(w.element_out)
});

const normalizeClaims = (waivers, ctx) =>
  validClaims(waivers)
    .filter(isPendingClaim)
    .map((w, index) => ({ ...describeClaim(w, ctx), priority: index + 1 }));

const processedClaims = (waivers, ctx) =>
  validClaims(waivers)
    .filter((w) => !isPendingClaim(w))
    .map((w) => ({ ...describeClaim(w, ctx), accepted: w.result === 'a' }));

const squadFrom = (picks, ctx) =>
  [...picks].sort((a, b) => a.position - b.position).map((pick) => ctx.describe(pick.element));

async function getTransactions(linkKey, client) {
  const session = await openLink(linkKey);
  const [res, ctx, details] = await Promise.all([
    session.request('GET', `/draft/entry/${session.entryId}/transactions`),
    gameContext(client),
    client.getLeagueDetails(parseInt(config.LEAGUE_ID, 10))
  ]);
  if (res.status !== 200 || !res.data || typeof res.data !== 'object') {
    throw upstreamError(res, 'load your waivers');
  }

  let picks = Array.isArray(res.data.picks) && res.data.picks[0]?.element ? res.data.picks : null;
  if (!picks) picks = (await fetchMyTeam(session)).data.picks;

  const waivers = Array.isArray(res.data.waivers) ? res.data.waivers : [];
  return {
    entry_id: session.entryId,
    event: ctx.event,
    mode: transferMode(ctx, details.league),
    waivers_time: ctx.waiversTime,
    deadline: ctx.deadline,
    waiver_order: (details.league_entries || [])
      .filter((e) => e.entry_id)
      .map((e) => ({
        entry_id: e.entry_id,
        entry_name: e.entry_name || '',
        waiver_pick: e.waiver_pick ?? null,
        me: e.entry_id === session.entryId
      }))
      .sort((a, b) => (a.waiver_pick ?? 99) - (b.waiver_pick ?? 99)),
    claims: normalizeClaims(waivers, ctx),
    processed: processedClaims(waivers, ctx),
    squad: squadFrom(picks, ctx),
    link: session.linkStatus(),
    diagnostics: {
      transactions_keys: keysOf(res.data),
      waiver_keys: keysOf(waivers[0]),
      waiver_results: [...new Set(waivers.map((w) => w?.result ?? null))],
      waiver_events: [...new Set(waivers.map((w) => w?.event ?? null))],
      watchlist_size: Array.isArray(res.data.watchlist) ? res.data.watchlist.length : null,
      trades_size: Array.isArray(res.data.trades) ? res.data.trades.length : null,
      game: ctx.game
    }
  };
}

// A swap must be like for like, out of the manager's own squad
function validateSwaps(swaps, squadElements, ctx) {
  const seen = new Set();
  for (const swap of swaps) {
    const valid =
      swap &&
      Number.isInteger(swap.element_in) &&
      Number.isInteger(swap.element_out) &&
      ctx.players[swap.element_in] &&
      ctx.players[swap.element_out];
    if (!valid) throw new LinkError(400, 'invalid_claims', 'That claim names a player FPL does not know.');

    const playerIn = ctx.describe(swap.element_in);
    const playerOut = ctx.describe(swap.element_out);
    if (!squadElements.has(swap.element_out)) {
      throw new LinkError(400, 'invalid_claims', `${playerOut.web_name} is not in your squad.`);
    }
    if (squadElements.has(swap.element_in)) {
      throw new LinkError(400, 'invalid_claims', `${playerIn.web_name} is already in your squad.`);
    }
    if (playerIn.pos !== playerOut.pos) {
      throw new LinkError(
        400,
        'invalid_claims',
        `${playerIn.web_name} (${playerIn.pos}) cannot replace ${playerOut.web_name} (${playerOut.pos}).`
      );
    }
    const pair = `${swap.element_in}:${swap.element_out}`;
    if (seen.has(pair)) {
      throw new LinkError(400, 'invalid_claims', `${playerIn.web_name} for ${playerOut.web_name} is listed twice.`);
    }
    seen.add(pair);
  }
}

async function transferContext(session, client) {
  const [team, ctx, details] = await Promise.all([
    fetchMyTeam(session),
    gameContext(client),
    client.getLeagueDetails(parseInt(config.LEAGUE_ID, 10))
  ]);
  return {
    ctx,
    mode: transferMode(ctx, details.league),
    squadElements: new Set(team.data.picks.map((pick) => pick.element))
  };
}

async function saveWaivers(linkKey, claims, client) {
  if (!Array.isArray(claims) || claims.length > MAX_CLAIMS) {
    throw new LinkError(400, 'invalid_claims', `Send a list of at most ${MAX_CLAIMS} claims.`);
  }
  const session = await openLink(linkKey);
  const { ctx, mode, squadElements } = await transferContext(session, client);
  if (mode !== 'waivers') {
    throw new LinkError(409, 'wrong_mode', 'Waiver claims are closed right now. Reload to see what is open.');
  }
  validateSwaps(claims, squadElements, ctx);

  // The whole list is replaced on FPL, in this order
  const body = claims.map((claim, index) => ({
    element_in: claim.element_in,
    element_out: claim.element_out,
    priority: index + 1
  }));
  const res = await session.request('POST', `/draft/entry/${session.entryId}/waivers`, body);
  if (res.status === 400) {
    throw new LinkError(400, 'invalid_claims', `FPL refused the claims: ${upstreamDetail(res.data) || 'no reason given'}`);
  }
  if (!writeAccepted(res)) throw upstreamError(res, 'save your claims');

  // Trust nothing: read the list back and make sure it is the one sent
  const check = await session.request('GET', `/draft/entry/${session.entryId}/transactions`);
  if (check.status !== 200) throw upstreamError(check, 'confirm your claims');
  const saved = normalizeClaims(check.data?.waivers, ctx);
  const matches =
    saved.length === body.length &&
    saved.every((c, i) => c.element_in === body[i].element_in && c.element_out === body[i].element_out);
  if (!matches) {
    throw new LinkError(
      502,
      'upstream',
      'FPL answered, but the claims on FPL do not match what was sent. Check them on FPL.',
      { sent: body.length, found: saved.length }
    );
  }
  console.log('fpl-link saved', saved.length, 'claims for entry', session.entryId);
  return { claims: saved, diagnostics: { save_response_type: Array.isArray(res.data) ? 'array' : typeof res.data } };
}

async function signFreeAgent(linkKey, swap, client) {
  const session = await openLink(linkKey);
  const { ctx, mode, squadElements } = await transferContext(session, client);
  if (mode !== 'free_agency') {
    throw new LinkError(409, 'wrong_mode', 'Free agency is not open right now. Reload to see what is open.');
  }
  validateSwaps([swap], squadElements, ctx);

  const res = await session.request('POST', `/draft/entry/${session.entryId}/free-agency`, [
    { element_in: swap.element_in, element_out: swap.element_out }
  ]);
  // Ownership just changed (or FPL said our cached view of it is stale)
  for (const key of ['element-status', 'transactions:raw', 'transactions']) {
    cache.del(`league:${config.LEAGUE_ID}:${key}`);
  }
  cache.del(`players:data:${config.LEAGUE_ID}`);

  if (res.status === 400) {
    const detail = upstreamDetail(res.data);
    const gone = /is not available/.test(detail);
    throw new LinkError(
      400,
      gone ? 'not_available' : 'invalid_claims',
      gone
        ? `${ctx.describe(swap.element_in).web_name} is not available any more.`
        : `FPL refused the signing: ${detail || 'no reason given'}`
    );
  }
  if (!writeAccepted(res)) throw upstreamError(res, 'sign the player');

  // Trust nothing: read the squad back and make sure the swap happened
  const picks = (await fetchMyTeam(session)).data.picks;
  const squad = new Set(picks.map((pick) => pick.element));
  if (!squad.has(swap.element_in) || squad.has(swap.element_out) || squad.size !== 15) {
    throw new LinkError(502, 'upstream', 'FPL answered, but your squad does not show the signing. Check it on FPL.');
  }
  console.log('fpl-link signed a free agent for entry', session.entryId);
  return { ok: true, squad: squadFrom(picks, ctx), diagnostics: { response_keys: keysOf(res.data) } };
}

// Public league data: everyone nobody owns, in draft element ids
async function getFreeAgents(leagueId, client) {
  if (String(leagueId) !== String(config.LEAGUE_ID)) {
    throw new LinkError(400, 'bad_request', 'Free agents are only listed for the home league.');
  }
  const [status, bootstrap, teams, epByCode] = await Promise.all([
    client.getElementStatus(parseInt(leagueId, 10)),
    client.getBootstrapStatic(),
    client.getTeamsMap(),
    client.getEpNextByCode().catch(() => ({}))
  ]);
  const free = new Set(
    (status.element_status || []).filter((s) => !s.owner && s.status === 'a').map((s) => s.element)
  );
  const players = (bootstrap.elements || [])
    .filter((p) => free.has(p.id) && p.status !== 'u')
    .map((p) => ({
      element: p.id,
      code: p.code ?? null,
      web_name: p.web_name || '',
      full_name: `${p.first_name || ''} ${p.second_name || ''}`.trim(),
      pos: POSITION_SHORT[p.element_type] || null,
      team_short: teams[p.team]?.short_name || null,
      total_points: p.total_points ?? 0,
      form: parseFloat(p.form) || 0,
      ep_next: epByCode[p.code] ?? 0,
      status: p.status || 'a',
      news: p.news || '',
      chance: p.chance_of_playing_next_round ?? null
    }))
    .sort((a, b) => b.total_points - a.total_points);
  return { players };
}

async function disconnect(linkKey) {
  if (typeof linkKey !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(linkKey)) return;
  const keyHash = hashKey(linkKey);
  const row = await store.get(keyHash).catch(() => null);
  await store.delete(keyHash);
  if (row) recordEvent('disconnect', { entry: row.entry_id });
}

// ============== HTTP ==============

export function fplLinkPublicConfig() {
  return {
    enabled: !!storeKind(),
    authorize_url: `${AUTH_BASE}/authorize`,
    client_id: CLIENT_ID,
    redirect_uri: REDIRECT_URI,
    scope: SCOPE
  };
}

export function createFplLinkRouter({ client, connectLimiter, writeLimiter }) {
  const router = express.Router();

  router.use(express.json({ limit: '16kb' }));
  router.use((req, res, next) => {
    res.set('Cache-Control', 'no-store');
    if (!storeKind()) {
      return res.status(503).json({ error: 'Connecting to FPL is not set up on this server.', code: 'not_configured' });
    }
    next();
  });

  const handle = (fn) => async (req, res) => {
    try {
      res.json(await fn(req.body || {}, req));
    } catch (e) {
      if (e instanceof LinkError) {
        return res.status(e.status).json({ error: e.message, code: e.code, diagnostics: e.diagnostics });
      }
      console.error('fpl-link error:', e.response?.data || e.stack || e.message);
      res.status(500).json({ error: 'Something went wrong on the tracker. Try again.', code: 'server' });
    }
  };

  router.post(
    '/connect',
    connectLimiter,
    handle((body) =>
      connect(
        {
          url: body.url,
          verifier: body.verifier,
          leagueId: body.league_id,
          entryHint: parseInt(body.entry_id, 10) || null
        },
        client
      )
    )
  );
  router.post('/team', handle((body) => getTeam(body.key, client)));
  router.post('/team/save', writeLimiter, handle((body) => saveTeam(body.key, body, client)));
  router.post('/transactions', handle((body) => getTransactions(body.key, client)));
  router.post('/waivers/save', writeLimiter, handle((body) => saveWaivers(body.key, body.claims, client)));
  router.post(
    '/free-agent',
    writeLimiter,
    handle((body) =>
      signFreeAgent(body.key, { element_in: body.element_in, element_out: body.element_out }, client)
    )
  );
  router.get('/free-agents/:leagueId', handle((body, req) => getFreeAgents(req.params.leagueId, client)));
  router.post(
    '/disconnect',
    handle(async (body) => {
      await disconnect(body.key);
      return { ok: true };
    })
  );

  router.use((err, req, res, next) => {
    res.status(400).json({ error: 'Invalid request.', code: 'bad_request' });
  });

  return router;
}
