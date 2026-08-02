# FPL Draft Tracker

A Progressive Web App (PWA) to track your Fantasy Premier League Draft league standings, analyze performance, view live updates, and get insights on player form and fixtures.

## Features

### Standings Tab

#### Season Standings

- View current league standings with rank movements
- W-D-L records, points for/against
- Gameweek and total points

#### Monthly Stats

- See who scored the most points each month
- Track monthly winners with crown badges
- Gameweek breakdown per month

### Games Tab 🆕

- **Fixture Schedule**: View all Premier League fixtures by gameweek
- **Live Scores**: Real-time score updates during matches
- **Gameweek Navigation**: Browse previous and upcoming gameweeks
- **Deadlines Display**: GW deadline and waivers deadline with countdown timers
- **Match Stats**: Click any started/finished match to see detailed stats:
  - Goals, assists, own goals
  - Yellow/red cards
  - Saves (goalkeepers)
  - Bonus points (provisional and confirmed)
  - BPS (Bonus Points System) leaders
  - Defensive contributions

### Stats Tab

#### Player Expected Points

- Top 5 players by expected points for next GW
- Search for any player's expected points
- Real-time search filtering

#### Team Expected Points

- Predicted points for each manager's starting XI
- Flagged bench players with high expected points
- Expandable squad breakdown view

#### In Form Players

- Top 10 players based on recent form (last 5 gameweeks)
- Points breakdown per gameweek
- Position and team info
- Color-coded point totals

#### Fixture Difficulty

- Upcoming fixtures for all PL teams (next 3 GWs)
- Color-coded difficulty ratings (easy/medium/hard)
- Teams ranked by average fixture difficulty
- Home/Away indicators

#### Bench Points

- Track points left on the bench per manager
- Total, average, and worst gameweek stats
- Expandable per-gameweek breakdown
- Identify managers leaving the most points on bench

### Live Updates Tab

- **Pitch View**: Visual formation display with team jerseys
- **Live Points**: Real-time points for each player (updates every 30 seconds)
- **Event Icons**: Goals ⚽, assists 🅰️, clean sheets 🛡️, cards 🟨🟥
- **Bonus Points**: Provisional bonus shown as superscript (+3, +2, +1)
- **Team Selector**: Switch between any team in your league
- **Default Team**: Star your favorite team for auto-selection
- **Bench Display**: See bench points too
- **Fixture Display**: Shows opponent and venue for upcoming matches
- **Availability Bars**: Color-coded player availability (red/orange/yellow)
- **Player Stats Modal**: Click any player to see detailed stats:
  - Minutes played, goals, assists
  - Expected stats (xG, xA, xGC)
  - Defensive contributions
  - Cards, saves, bonus points
  - Player news/injury updates
- **Loading Indicator**: Spinner shows when data is refreshing

### PWA Features

- **Installable**: Add to home screen on iOS/Android
- **Pull to Refresh**: Native-feeling refresh gesture on mobile
- **Offline Support**: Static assets cached for faster loads
- **URL Navigation**: Deep links to tabs (e.g., `#live`, `#stats/bench`, `#games`)
- **Tab Persistence**: Refresh stays on current tab

## Setup

### 1. Install Dependencies

```bash
npm install
```

### 2. Run the Application

```bash
npm start
```

Or for development with auto-reload:

```bash
npm run dev
```

The app will start at `http://localhost:5050`

## Usage

1. Open `http://localhost:5050` in your browser
2. The app auto-loads the configured league (`LEAGUE_ID` env var, or the
   default in `server/config.js`). Note: the server-configured league always
   wins on page load — entering a different ID in the UI only lasts until
   the next reload. To change league for good, set `LEAGUE_ID` and redeploy.
4. Navigate between tabs:
   - **Standings**: Season standings and monthly breakdown
   - **Games**: Fixture schedule with live scores and match stats
   - **Stats**: Expected Points, In Form Players, Fixtures, Bench Points
   - **Live**: Real-time pitch view with live points

**Installing as PWA:**

- **iOS**: Open in Safari → Share → "Add to Home Screen"
- **Android**: Chrome menu → "Add to Home Screen"
- **Desktop**: Click install icon in address bar

**Finding your League ID:**

1. Go to [draft.premierleague.com](https://draft.premierleague.com)
2. Log in and navigate to your league
3. The URL will look like: `https://draft.premierleague.com/league/12345/standings`
4. Your League ID is `12345`

## Performance & Caching

The app implements intelligent caching to reduce load on FPL's API and improve response times:

- **Static Data** (24 hours): Player info, team data, gameweek schedule
- **League Data** (1 hour): Standings, league info
- **Live Data** (30 seconds): Live scores, fixture stats during matches
- **Expected Points** (3 hours): Player expected points, team predictions
- **Heavy Computations** (1-6 hours): Bench analysis, monthly stats

**Monitor cache performance:**

- Visit `http://localhost:5050/api/cache/stats` to see hit rate and cache keys

This means multiple users can use the app simultaneously without overwhelming FPL's API!

## API Endpoints

| Endpoint                              | Description                                 |
| ------------------------------------- | ------------------------------------------- |
| `GET /api/config`                     | Get app configuration                       |
| `GET /api/cache/stats`                | Get cache statistics (hits, misses, keys)   |
| `GET /api/league/<id>/info`           | Get league name and basic info              |
| `GET /api/league/<id>/standings`      | Get current standings                       |
| `GET /api/league/<id>/monthly`        | Get monthly points breakdown                |
| `GET /api/league/<id>/bench`          | Get bench points for all managers           |
| `GET /api/league/<id>/predictions`    | Get predicted points for next GW            |
| `GET /api/league/<id>/live/<entryId>` | Get live points for a specific team         |
| `GET /api/gameweek/current`           | Get current gameweek number                 |
| `GET /api/games/<gw>`                 | Get fixtures for a gameweek                 |
| `GET /api/fixture/<id>/stats`         | Get detailed stats for a fixture            |
| `GET /api/deadlines`                  | Get GW and waivers deadlines                |
| `GET /api/players/in-form`            | Get top in-form players (query: gws, top)   |
| `GET /api/players/expected-points`    | Get all players with expected points        |
| `GET /api/fixtures/difficulty`        | Get fixture difficulty ratings (query: gws) |

## Project Structure

```
fpl-draft-tracker/
├── server/
│   ├── index.js          # Express app & API routes
│   ├── api-client.js     # FPL Draft API client
│   ├── data-processor.js # Data processing logic
│   └── config.js         # Configuration
├── package.json          # Node.js dependencies
├── vercel.json           # Vercel deployment config
├── templates/
│   └── index.html        # Main HTML template
└── static/
    ├── styles.css        # Styling
    ├── app.js            # Frontend JavaScript (SPA)
    ├── manifest.json     # PWA manifest
    ├── sw.js             # Service worker
    ├── favicon.png       # App icon
    ├── icons/            # PWA icons
    ├── jerseys/          # Team jersey images
    └── badges/           # Team badge images
```

## Deployment

The app is configured for deployment on Vercel. Simply connect your repository and deploy.

## Analytics

The app includes Google Analytics 4 (GA4) for tracking:

- Page views and navigation
- Tab usage patterns
- User engagement metrics

## Tech Stack

- **Backend**: Node.js/Express
- **Frontend**: Vanilla JavaScript (SPA)
- **Styling**: Custom CSS with CSS variables
- **API**: FPL Draft API + Main FPL API
- **PWA**: Service Worker, Web App Manifest
- **Pull to Refresh**: pulltorefresh.js
- **Analytics**: Google Analytics 4

## Notes

- **API Delay**: FPL API has a 2-5 minute delay compared to real-time match events
- **Live Updates**: Data refreshes every 30 seconds when on Live tab
- **Bonus Points**: Shown as provisional during matches, finalized ~1 hour after
- **Caching**: League data cached during session to minimize API calls
- **Lazy Loading**: Heavy data (bench points, fixtures) loaded on demand
- **LocalStorage**: Stores league ID and default team preference
- **Mobile-First**: Responsive design optimized for all screen sizes
- **Real Jerseys**: Actual team kit images for player cards
- **Availability Status**: Players flagged with injury/suspension news
