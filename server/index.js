/**
 * FPL Draft Tracker - Express Application
 */
import express from 'express';
import path from 'path';
import { fileURLToPath } from 'url';
import { config } from './config.js';
import { FPLDraftClient } from './api-client.js';
import { LeagueDataProcessor } from './data-processor.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.join(__dirname, '..');

const app = express();

// Initialize client and processor
const client = new FPLDraftClient();
const processor = new LeagueDataProcessor(client);

// Serve static files
app.use('/static', express.static(path.join(rootDir, 'static')));

// Main page - serve index.html
app.get('/', (req, res) => {
  res.sendFile(path.join(rootDir, 'templates', 'index.html'));
});

// API Routes

app.get('/api/config', (req, res) => {
  res.json({
    configured: config.isConfigured(),
    league_id: config.LEAGUE_ID
  });
});

app.get('/api/league/:leagueId/info', async (req, res) => {
  try {
    const info = await processor.getLeagueInfo(req.params.leagueId);
    res.json(info);
  } catch (e) {
    console.error('Error getting league info:', e.message);
    res.status(500).json({ error: e.message });
  }
});

app.get('/api/league/:leagueId/standings', async (req, res) => {
  try {
    const standings = await processor.getLeagueStandings(req.params.leagueId);
    res.json(standings);
  } catch (e) {
    console.error('Error getting standings:', e.message);
    res.status(500).json({ error: e.message });
  }
});

app.get('/api/league/:leagueId/monthly', async (req, res) => {
  try {
    const monthly = await processor.getMonthlyPoints(req.params.leagueId);
    res.json(monthly);
  } catch (e) {
    console.error('Error getting monthly stats:', e.message);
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
  try {
    const gw = req.params.gameweek ? parseInt(req.params.gameweek) : null;
    const schedule = await processor.getGamesSchedule(gw);
    res.json(schedule);
  } catch (e) {
    console.error('Error getting games schedule:', e.message);
    res.status(500).json({ error: e.message });
  }
});

app.get('/api/fixture/:fixtureId/stats', async (req, res) => {
  try {
    const fixtureId = parseInt(req.params.fixtureId);
    const stats = await processor.getFixtureStats(fixtureId);
    if (!stats) {
      return res.status(404).json({ error: 'Fixture not found' });
    }
    res.json(stats);
  } catch (e) {
    console.error('Error getting fixture stats:', e.message);
    res.status(500).json({ error: e.message });
  }
});

app.get('/api/league/:leagueId/bench', async (req, res) => {
  try {
    const benchData = await processor.getBenchPoints(req.params.leagueId);
    res.json(benchData);
  } catch (e) {
    console.error('Error getting bench stats:', e.message);
    res.status(500).json({ error: e.message });
  }
});

app.get('/api/players/in-form', async (req, res) => {
  try {
    const numGws = parseInt(req.query.gws) || 5;
    const topN = parseInt(req.query.top) || 10;
    const data = await processor.getInFormPlayers(numGws, topN);
    res.json(data);
  } catch (e) {
    console.error('Error getting in-form players:', e.message);
    res.status(500).json({ error: e.message });
  }
});

app.get('/api/fixtures/difficulty', async (req, res) => {
  try {
    const numGws = parseInt(req.query.gws) || 3;
    const data = await processor.getFixtureDifficulty(numGws);
    res.json(data);
  } catch (e) {
    console.error('Error getting fixture difficulty:', e.message);
    res.status(500).json({ error: e.message });
  }
});

app.get('/api/league/:leagueId/predictions', async (req, res) => {
  try {
    const data = await processor.getPredictions(req.params.leagueId);
    res.json(data);
  } catch (e) {
    console.error('Error getting predictions:', e.message);
    res.status(500).json({ error: e.message });
  }
});

app.get('/api/players/expected-points', async (req, res) => {
  try {
    const leagueId = req.query.league_id;
    const filterAvailable = req.query.filter_available === 'true';
    
    let players = await client.getAllPlayersEp();
    const currentGw = await client.getCurrentGameweek();
    
    if (filterAvailable && leagueId) {
      const ownedPlayerIds = await client.getOwnedPlayersInLeague(leagueId);
      players = players.filter(p => !ownedPlayerIds.has(p.id));
    }
    
    res.json({
      current_gw: currentGw,
      next_gw: currentGw + 1,
      players
    });
  } catch (e) {
    console.error('Error getting expected points:', e.message);
    res.status(500).json({ error: e.message });
  }
});

// Live updates endpoint
app.get('/api/league/:leagueId/live/:entryId', async (req, res) => {
  try {
    const data = await processor.getLiveTeam(req.params.leagueId, parseInt(req.params.entryId));
    res.json(data);
  } catch (e) {
    console.error('Error getting live data:', e.message);
    res.status(500).json({ error: e.message });
  }
});

// Debug endpoints
app.get('/api/debug/event/:eventId/live', async (req, res) => {
  try {
    const data = await client.getEventLive(parseInt(req.params.eventId));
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
  try {
    const data = await client.getEntryEvent(
      parseInt(req.params.entryId),
      parseInt(req.params.eventId)
    );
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

  if (!config.isConfigured()) {
    console.log('\n⚠️  No league configured!');
    console.log('Create a .env file with your LEAGUE_ID');
    console.log('See README.md for instructions');
  } else {
    console.log(`\n✓ Configured for League ID: ${config.LEAGUE_ID}`);
  }

  console.log(`\nStarting server at http://localhost:${port}`);
  console.log('='.repeat(60) + '\n');

  app.listen(port, '0.0.0.0', () => {
    console.log(`Server running on port ${port}`);
  });
}

