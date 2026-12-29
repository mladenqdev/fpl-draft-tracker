/**
 * FPL Draft Tracker - Express Application
 */
import express from 'express';
import path from 'path';
import { fileURLToPath } from 'url';
import rateLimit from 'express-rate-limit';
import { config } from './config.js';
import { FPLDraftClient } from './api-client.js';
import { LeagueDataProcessor } from './data-processor.js';
import { cache, CACHE_TTL } from './cache.js';
import { supabaseRest } from './supabase.js';
import { createFplLinkRouter, fplLinkPublicConfig } from './fpl-link.js';
import { createScoutTeam } from './scout-team.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.join(__dirname, '..');

const app = express();

// Vercel's proxy puts the visitor's address in X-Forwarded-For. Without this
// Express sees the proxy, and all visitors share one rate limit allowance.
// One hop, and only there: anywhere else a client could write the header.
if (process.env.VERCEL === '1') app.set('trust proxy', 1);

// ============== RATE LIMITING ==============
// Rate limits only matter on the public deployment - locally they just
// get in the way of testing (a few Load clicks burn the whole window)
const isLocalDev = process.env.VERCEL !== '1';

// General API rate limiter - 100 requests per 15 minutes per IP.
// The live endpoint is exempt (it polls every 30s) and has its own limiter,
// and so are player cards (one request per player looked at).
const hasOwnLimiter = /^\/api\/(league\/[^/]+\/live\/|player\/)/;
const apiLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 100,
  message: { error: 'Too many requests, please try again later.' },
  standardHeaders: true,
  legacyHeaders: false,
  skip: (req) => isLocalDev || hasOwnLimiter.test(req.originalUrl.split('?')[0]),
});

const playerCardLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 150,
  message: { error: 'Too many player cards opened, please try again later.' },
  standardHeaders: true,
  legacyHeaders: false,
  skip: () => isLocalDev,
});

// Generous limiter for the polled live endpoint (30s polling = 30/15min per viewer)
const liveLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 600,
  message: { error: 'Too many requests, please try again later.' },
  standardHeaders: true,
  legacyHeaders: false,
  skip: () => isLocalDev,
});

// Stricter limiter for heavy endpoints (bench, predictions, monthly)
const heavyEndpointLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 30,
  message: { error: 'Too many requests to this endpoint, please try again later.' },
  standardHeaders: true,
  legacyHeaders: false,
  skip: () => isLocalDev,
});

// The season race loads with every visit to Standings, so it gets its own
// allowance instead of eating into the heavy endpoints'
const storyLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 30,
  message: { error: 'Too many requests to this endpoint, please try again later.' },
  standardHeaders: true,
  legacyHeaders: false,
  skip: () => isLocalDev,
});

// Each connect attempt spends a one-time FPL login code
const fplConnectLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 10,
  message: { error: 'Too many connect attempts, please try again later.' },
  standardHeaders: true,
  legacyHeaders: false,
  skip: () => isLocalDev,
});

// Writes change a manager's real FPL team
const fplWriteLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 40,
  message: { error: 'Too many changes in a short time, please try again later.' },
  standardHeaders: true,
  legacyHeaders: false,
  skip: () => isLocalDev,
});

// Apply general rate limiting to all API routes
app.use('/api/', apiLimiter);

// ============== INPUT VALIDATION HELPERS ==============
// Ids are refused unless they are a plain positive whole number. parseInt
// alone would read "5abc" as 5 and answer about something nobody asked for.
const parseId = (value) => (/^[1-9]\d{0,9}$/.test(value) ? Number(value) : null);

/**
 * Validates and parses a league ID
 * @param {string} leagueId - The league ID to validate
 * @returns {{ valid: boolean, value?: number, error?: string }}
 */
function validateLeagueId(leagueId) {
  if (!leagueId || typeof leagueId !== 'string') {
    return { valid: false, error: 'League ID is required' };
  }
  if (!/^\d+$/.test(leagueId)) {
    return { valid: false, error: 'Invalid league ID format' };
  }
  const parsed = parseInt(leagueId, 10);
  if (parsed <= 0 || parsed > 999999999) {
    return { valid: false, error: 'Invalid league ID format' };
  }
  return { valid: true, value: parsed };
}

/**
 * Validates and parses an entry ID
 * @param {string|number} entryId - The entry ID to validate
 * @returns {{ valid: boolean, value?: number, error?: string }}
 */
function validateEntryId(entryId) {
  const parsed = parseId(entryId);
  if (!parsed) {
    return { valid: false, error: 'Invalid entry ID' };
  }
  return { valid: true, value: parsed };
}

/**
 * Validates and parses a gameweek number
 * @param {string|number} gw - The gameweek to validate
 * @returns {{ valid: boolean, value?: number, error?: string }}
 */
function validateGameweek(gw) {
  if (gw === undefined || gw === null || gw === '') {
    return { valid: true, value: null }; // Optional parameter
  }
  const parsed = parseId(gw);
  if (!parsed || parsed > 38) {
    return { valid: false, error: 'Gameweek must be between 1 and 38' };
  }
  return { valid: true, value: parsed };
}

/**
 * Validates and parses a fixture ID
 * @param {string|number} fixtureId - The fixture ID to validate
 * @returns {{ valid: boolean, value?: number, error?: string }}
 */
function validateFixtureId(fixtureId) {
  const parsed = parseId(fixtureId);
  if (!parsed) {
    return { valid: false, error: 'Invalid fixture ID' };
  }
  return { valid: true, value: parsed };
}

/**
 * Validates positive integer query parameters
 * @param {string|number} value - The value to validate
 * @param {number} min - Minimum allowed value
 * @param {number} max - Maximum allowed value
 * @param {number} defaultVal - Default value if not provided
 * @returns {number}
 */
function validatePositiveInt(value, min, max, defaultVal) {
  if (value === undefined || value === null || value === '') {
    return defaultVal;
  }
  const parsed = parseInt(value, 10);
  if (isNaN(parsed)) return defaultVal;
  return Math.max(min, Math.min(max, parsed));
}

// Initialize client and processor
const client = new FPLDraftClient();
const processor = new LeagueDataProcessor(client);
const scoutTeam = createScoutTeam({ client, processor });

// Serve static files
app.use('/static', express.static(path.join(rootDir, 'static')));

// Main page - serve index.html
app.get('/', (req, res) => {
  res.sendFile(path.join(rootDir, 'templates', 'index.html'));
});

// Service worker at root scope - registered from /sw.js so it can control
// the page (a SW served under /static/ can only claim /static/ and never
// gets controllerchange-driven updates). no-cache so updates land promptly.
app.get('/sw.js', (req, res) => {
  res.set('Cache-Control', 'no-cache');
  res.sendFile(path.join(rootDir, 'static', 'sw.js'));
});

// API Routes

app.get('/api/config', (req, res) => {
  // The configured league is the "home" league, not an override - the client
  // keeps league-specific features (cash, legacy) exclusive to it. It is
  // never advertised in the UI; regulars have it in localStorage already.
  res.json({
    league_id: config.LEAGUE_ID,
    home_league_id: config.LEAGUE_ID,
    vapid_public_key: config.VAPID_PUBLIC_KEY,
    push_enabled: config.pushConfigured(),
    fpl_link: fplLinkPublicConfig()
  });
});

// ============== PUSH SUBSCRIPTIONS (Supabase-backed) ==============
// The browser posts its PushSubscription here; we persist it (keyed by
// endpoint) so the Supabase cron/edge function can deliver live-event
// notifications for the currently selected team.
app.post('/api/push/subscribe', express.json(), async (req, res) => {
  if (!config.pushConfigured()) {
    return res.status(503).json({ error: 'Push not configured' });
  }
  const { subscription, entry_id } = req.body || {};
  const entryId = parseId(entry_id);
  if (!subscription || !subscription.endpoint || !entryId) {
    return res.status(400).json({ error: 'Invalid subscription payload' });
  }
  try {
    await supabaseRest('push_subscriptions?on_conflict=endpoint', {
      method: 'POST',
      body: {
        endpoint: subscription.endpoint,
        subscription,
        league_id: parseInt(config.LEAGUE_ID, 10),
        entry_id: entryId
      }
    });
    res.json({ ok: true });
  } catch (err) {
    console.error('push subscribe failed:', err.response?.data || err.message);
    res.status(502).json({ error: 'Failed to save subscription' });
  }
});

app.delete('/api/push/subscribe', express.json(), async (req, res) => {
  if (!config.pushConfigured()) {
    return res.status(503).json({ error: 'Push not configured' });
  }
  const { endpoint } = req.body || {};
  if (!endpoint) return res.status(400).json({ error: 'Missing endpoint' });
  try {
    await supabaseRest(
      `push_subscriptions?endpoint=eq.${encodeURIComponent(endpoint)}`,
      { method: 'DELETE' }
    );
    res.json({ ok: true });
  } catch (err) {
    console.error('push unsubscribe failed:', err.response?.data || err.message);
    res.status(502).json({ error: 'Failed to remove subscription' });
  }
});

// ============== FPL ACCOUNT LINK ==============
app.use(
  '/api/fpl',
  createFplLinkRouter({ client, connectLimiter: fplConnectLimiter, writeLimiter: fplWriteLimiter })
);

// Cache stats endpoint (monitoring) - local development only, the key
// list has no business being public
app.get('/api/cache/stats', (req, res) => {
  if (process.env.VERCEL === '1') {
    return res.status(404).json({ error: 'Not found' });
  }
  res.json(cache.getStats());
});

app.get('/api/league/:leagueId/info', async (req, res) => {
  const validation = validateLeagueId(req.params.leagueId);
  if (!validation.valid) {
    return res.status(400).json({ error: validation.error });
  }
  
  try {
    const info = await processor.getLeagueInfo(validation.value);
    res.json(info);
  } catch (e) {
    console.error('Error getting league info:', e.message);
    res.status(500).json({ error: e.message });
  }
});

app.get('/api/league/:leagueId/standings', async (req, res) => {
  const validation = validateLeagueId(req.params.leagueId);
  if (!validation.valid) {
    return res.status(400).json({ error: validation.error });
  }
  
  try {
    const standings = await processor.getLeagueStandings(validation.value);
    res.json(standings);
  } catch (e) {
    console.error('Error getting standings:', e.message);
    res.status(500).json({ error: e.message });
  }
});

// Monthly stats - heavy endpoint with stricter rate limit
app.get('/api/league/:leagueId/monthly', heavyEndpointLimiter, async (req, res) => {
  const validation = validateLeagueId(req.params.leagueId);
  if (!validation.valid) {
    return res.status(400).json({ error: validation.error });
  }
  
  try {
    const monthly = await cache.wrap(
      `league:${validation.value}:monthly`,
      () => processor.getMonthlyPoints(validation.value),
      CACHE_TTL.MONTHLY_STATS
    );
    res.json(monthly);
  } catch (e) {
    console.error('Error getting monthly stats:', e.message);
    res.status(500).json({ error: e.message });
  }
});

// Season story (race chart + records) - fans out to entry histories
app.get('/api/league/:leagueId/story', storyLimiter, async (req, res) => {
  const validation = validateLeagueId(req.params.leagueId);
  if (!validation.valid) {
    return res.status(400).json({ error: validation.error });
  }

  try {
    const story = await cache.wrap(
      `league:${validation.value}:story`,
      () => processor.getSeasonStory(validation.value),
      CACHE_TTL.SEASON_STORY
    );
    res.json(story);
  } catch (e) {
    console.error('Error getting season story:', e.message);
    res.status(500).json({ error: e.message });
  }
});

app.get('/api/league/:leagueId/draft', async (req, res) => {
  const validation = validateLeagueId(req.params.leagueId);
  if (!validation.valid) {
    return res.status(400).json({ error: validation.error });
  }

  try {
    const recap = await cache.wrap(
      `league:${validation.value}:draft`,
      () => processor.getDraftRecap(validation.value),
      CACHE_TTL.DRAFT_RECAP
    );
    res.json(recap);
  } catch (e) {
    console.error('Error getting draft recap:', e.message);
    res.status(500).json({ error: e.message });
  }
});

app.get('/api/gameweek/current', async (req, res) => {
  try {
    const gw = await client.getCurrentGameweek();
    res.json({ current_gameweek: gw });
  } catch (e) {
    console.error('Error getting current GW:', e.message);
    res.status(500).json({ error: e.message });
  }
});

app.get('/api/deadlines', async (req, res) => {
  try {
    const deadlines = await client.getDeadlines();
    res.json(deadlines);
  } catch (e) {
    console.error('Error getting deadlines:', e.message);
    res.status(500).json({ error: e.message });
  }
});

app.get('/api/games/:gameweek?', async (req, res) => {
  const validation = validateGameweek(req.params.gameweek);
  if (!validation.valid) {
    return res.status(400).json({ error: validation.error });
  }
  
  try {
    const schedule = await processor.getGamesSchedule(validation.value);
    res.json(schedule);
  } catch (e) {
    console.error('Error getting games schedule:', e.message);
    res.status(500).json({ error: e.message });
  }
});

app.get('/api/fixture/:fixtureId/stats', async (req, res) => {
  const validation = validateFixtureId(req.params.fixtureId);
  if (!validation.valid) {
    return res.status(400).json({ error: validation.error });
  }
  
  try {
    const stats = await processor.getFixtureStats(validation.value);
    if (!stats) {
      return res.status(404).json({ error: 'Fixture not found' });
    }
    res.json(stats);
  } catch (e) {
    console.error('Error getting fixture stats:', e.message);
    res.status(500).json({ error: e.message });
  }
});

// Bench points - heavy endpoint with stricter rate limit
app.get('/api/league/:leagueId/bench', heavyEndpointLimiter, async (req, res) => {
  const validation = validateLeagueId(req.params.leagueId);
  if (!validation.valid) {
    return res.status(400).json({ error: validation.error });
  }
  
  try {
    const benchData = await cache.wrap(
      `league:${validation.value}:bench`,
      () => processor.getBenchPoints(validation.value),
      CACHE_TTL.BENCH_POINTS
    );
    res.json(benchData);
  } catch (e) {
    console.error('Error getting bench stats:', e.message);
    res.status(500).json({ error: e.message });
  }
});

// Transactions analysis - heavy endpoint (full-season live data fan-out)
app.get('/api/league/:leagueId/transactions', heavyEndpointLimiter, async (req, res) => {
  const validation = validateLeagueId(req.params.leagueId);
  if (!validation.valid) {
    return res.status(400).json({ error: validation.error });
  }

  try {
    const data = await cache.wrap(
      `league:${validation.value}:transactions`,
      () => processor.getTransactionsAnalysis(validation.value),
      CACHE_TTL.TRANSACTIONS
    );
    res.json(data);
  } catch (e) {
    console.error('Error getting transactions:', e.message);
    res.status(500).json({ error: e.message });
  }
});

app.get('/api/players/in-form', async (req, res) => {
  const numGws = validatePositiveInt(req.query.gws, 1, 10, 5);
  const topN = validatePositiveInt(req.query.top, 1, 50, 10);
  
  try {
    const data = await processor.getInFormPlayers(numGws, topN);
    res.json(data);
  } catch (e) {
    console.error('Error getting in-form players:', e.message);
    res.status(500).json({ error: e.message });
  }
});

// Home league only: the saved squads behind it are kept for one league
app.get('/api/league/:leagueId/scout-team', async (req, res) => {
  if (String(req.params.leagueId) !== String(config.LEAGUE_ID)) {
    return res.status(400).json({ error: 'The Scout team is only kept for the home league.' });
  }
  try {
    res.json(await scoutTeam.getView(parseInt(config.LEAGUE_ID, 10)));
  } catch (e) {
    console.error('Error getting Scout team:', e.message);
    res.status(500).json({ error: e.message });
  }
});

// Called by the scheduler (Supabase pg_cron) so the squad saved before a
// deadline is recent even when nobody opened the tab
app.get('/api/scout-team/snapshot', async (req, res) => {
  try {
    res.json(await scoutTeam.saveSnapshot(parseInt(config.LEAGUE_ID, 10)));
  } catch (e) {
    console.error('Error saving Scout team:', e.message);
    res.status(500).json({ error: e.message });
  }
});

app.get('/api/player/by-code/:code/card', playerCardLimiter, async (req, res) => {
  const code = parseId(req.params.code);
  if (!code) {
    return res.status(400).json({ error: 'Invalid player code' });
  }

  try {
    const data = await processor.getPlayerCardByCode(code);
    if (!data) return res.status(404).json({ error: 'Player not found' });
    res.json(data);
  } catch (e) {
    console.error('Error getting player card:', e.message);
    res.status(500).json({ error: e.message });
  }
});

app.get('/api/player/:elementId/card', playerCardLimiter, async (req, res) => {
  const elementId = parseId(req.params.elementId);
  if (!elementId) {
    return res.status(400).json({ error: 'Invalid player id' });
  }

  try {
    const data = await processor.getPlayerCard(elementId);
    if (!data) return res.status(404).json({ error: 'Player not found' });
    res.json(data);
  } catch (e) {
    console.error('Error getting player card:', e.message);
    res.status(500).json({ error: e.message });
  }
});

app.get('/api/fixtures/difficulty', async (req, res) => {
  const numGws = validatePositiveInt(req.query.gws, 1, 10, 3);
  
  try {
    const data = await processor.getFixtureDifficulty(numGws);
    res.json(data);
  } catch (e) {
    console.error('Error getting fixture difficulty:', e.message);
    res.status(500).json({ error: e.message });
  }
});

// Predictions - heavy endpoint with stricter rate limit
app.get('/api/league/:leagueId/predictions', heavyEndpointLimiter, async (req, res) => {
  const validation = validateLeagueId(req.params.leagueId);
  if (!validation.valid) {
    return res.status(400).json({ error: validation.error });
  }
  
  try {
    const data = await cache.wrap(
      `league:${validation.value}:predictions`,
      () => processor.getPredictions(validation.value),
      CACHE_TTL.PREDICTIONS
    );
    res.json(data);
  } catch (e) {
    console.error('Error getting predictions:', e.message);
    res.status(500).json({ error: e.message });
  }
});

app.get('/api/players/data', async (req, res) => {
  let leagueIdValue = null;
  
  if (req.query.league_id) {
    const validation = validateLeagueId(req.query.league_id);
    if (!validation.valid) {
      return res.status(400).json({ error: validation.error });
    }
    leagueIdValue = validation.value;
  }
  
  // An answer with a part missing is sent but not kept: for 3 hours it would
  // show every player as a free agent
  let complete = true;
  try {
    const result = await cache.wrap(
      `players:data:${leagueIdValue ?? 'none'}`,
      async () => {
        const players = await client.getAllPlayersData();

        // Current GW comes from the draft API - optional (0 = preseason/unavailable)
        let currentGw = 0;
        try {
          currentGw = await client.getCurrentGameweek();
        } catch (e) {
          complete = false;
          console.error('Current GW unavailable:', e.message);
        }

        // Ownership needs the draft API - optional, so player data still
        // works while that API is down (yearly reset, maintenance)
        let ownedPlayerIds = [];
        let ownedBy = {};
        if (leagueIdValue) {
          try {
            const ownership = await client.getOwnedPlayersInLeague(leagueIdValue);
            ownedPlayerIds = Array.from(ownership.ownedFplIds);
            ownedBy = ownership.ownedBy;
          } catch (e) {
            complete = false;
            console.error('Ownership unavailable:', e.message);
          }
        }

        return {
          current_gw: currentGw,
          next_gw: currentGw + 1,
          players,
          owned_player_ids: ownedPlayerIds,
          owned_by: ownedBy
        };
      },
      CACHE_TTL.PLAYER_DATA,
      { cacheIf: () => complete }
    );

    res.json(result);
  } catch (e) {
    console.error('Error getting player data:', e.message);
    res.status(500).json({ error: e.message });
  }
});

// Live updates endpoint
app.get('/api/league/:leagueId/live/:entryId', liveLimiter, async (req, res) => {
  const leagueValidation = validateLeagueId(req.params.leagueId);
  if (!leagueValidation.valid) {
    return res.status(400).json({ error: leagueValidation.error });
  }
  
  const entryValidation = validateEntryId(req.params.entryId);
  if (!entryValidation.valid) {
    return res.status(400).json({ error: entryValidation.error });
  }
  
  try {
    const data = await processor.getLiveTeam(leagueValidation.value, entryValidation.value);
    res.json(data);
  } catch (e) {
    console.error('Error getting live data:', e.message);
    res.status(500).json({ error: e.message });
  }
});

// Debug endpoints - local development only (hidden in production)
app.use('/api/debug', (req, res, next) => {
  if (process.env.VERCEL === '1') {
    return res.status(404).json({ error: 'Not found' });
  }
  next();
});

app.get('/api/debug/event/:eventId/live', async (req, res) => {
  const validation = validateGameweek(req.params.eventId);
  if (!validation.valid || validation.value === null) {
    return res.status(400).json({ error: 'Invalid event ID (must be 1-38)' });
  }
  
  try {
    const data = await client.getEventLive(validation.value);
    res.json(data);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.get('/api/debug/fixtures', async (req, res) => {
  try {
    const data = await client.getFixtures();
    res.json(data);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.get('/api/debug/entry/:entryId/event/:eventId', async (req, res) => {
  const entryValidation = validateEntryId(req.params.entryId);
  if (!entryValidation.valid) {
    return res.status(400).json({ error: entryValidation.error });
  }
  
  const eventValidation = validateGameweek(req.params.eventId);
  if (!eventValidation.valid || eventValidation.value === null) {
    return res.status(400).json({ error: 'Invalid event ID (must be 1-38)' });
  }
  
  try {
    // Copy - getEntryEvent is cached with useClones:false, don't mutate the cache
    const data = { ...(await client.getEntryEvent(entryValidation.value, eventValidation.value)) };
    const picks = data.picks ?? [];
    data._debug = {
      total_picks: picks.length,
      positions: picks.map(p => p.position),
      bench_picks: picks.filter(p => (p.position ?? 0) >= 12)
    };
    res.json(data);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// Export for Vercel serverless
export default app;

// Start server only when running locally (not on Vercel)
if (process.env.VERCEL !== '1') {
  const port = config.PORT;

  console.log('\n' + '='.repeat(60));
  console.log('FPL Draft Tracker (Node.js)');
  console.log('='.repeat(60));

  console.log(`\n✓ Configured for League ID: ${config.LEAGUE_ID}`);

  console.log(`\nStarting server at http://localhost:${port}`);
  console.log('='.repeat(60) + '\n');

  app.listen(port, '0.0.0.0', () => {
    console.log(`Server running on port ${port}`);
  });
}

