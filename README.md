# FPL Draft Tracker

A web application to track your Fantasy Premier League Draft league standings, analyze performance, and get insights on player form and fixtures.

## Features

### League Standings

- View current league standings with rank movements
- W-D-L records, points for/against
- Gameweek and total points

### Monthly Stats

- See who scored the most points each month
- Track monthly winners with crown badges
- Gameweek breakdown per month

### Expected Points (Predictions)

- **Player EP**: Top 5 players by expected points for next GW
- Search for any player's expected points
- **Team EP**: Predicted points for each manager's starting XI
- Flagged bench players with high expected points
- Expandable squad breakdown view

### In Form Players

- Top 10 players based on recent form (last 5 gameweeks)
- Points breakdown per gameweek
- Position and team info
- Color-coded point totals

### Bench Points

- Track points left on the bench per manager
- Total, average, and worst gameweek stats
- Expandable per-gameweek breakdown
- Identify managers leaving the most points on bench

### Fixture Difficulty

- Upcoming fixtures for all PL teams (next 3 GWs)
- Color-coded difficulty ratings (easy/medium/hard)
- Teams ranked by average fixture difficulty
- Home/Away indicators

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
2. The app auto-loads with a default league, or enter any League ID
3. Your league ID is saved in localStorage for next time
4. Navigate between tabs:
   - **Standings**: Current league table
   - **Monthly**: Points per month
   - **Stats**: Contains sub-tabs for Expected Points, In Form Players, Fixtures, and Bench Points

**Finding your League ID:**

1. Go to [draft.premierleague.com](https://draft.premierleague.com)
2. Log in and navigate to your league
3. The URL will look like: `https://draft.premierleague.com/league/12345/standings`
4. Your League ID is `12345`

## API Endpoints

| Endpoint                           | Description                                 |
| ---------------------------------- | ------------------------------------------- |
| `GET /api/league/<id>/info`        | Get league name and basic info              |
| `GET /api/league/<id>/standings`   | Get current standings                       |
| `GET /api/league/<id>/monthly`     | Get monthly points breakdown                |
| `GET /api/league/<id>/bench`       | Get bench points for all managers           |
| `GET /api/league/<id>/predictions` | Get predicted points for next GW            |
| `GET /api/gameweek/current`        | Get current gameweek number                 |
| `GET /api/players/in-form`         | Get top in-form players (query: gws, top)   |
| `GET /api/players/expected-points` | Get all players with expected points        |
| `GET /api/fixtures/difficulty`     | Get fixture difficulty ratings (query: gws) |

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
    ├── app.js            # Frontend JavaScript
    └── favicon.png       # App icon
```

## Deployment

The app is configured for deployment on Vercel. Simply connect your repository and deploy.

## Tech Stack

- **Backend**: Node.js/Express
- **Frontend**: Vanilla JavaScript (SPA)
- **Styling**: Custom CSS with CSS variables
- **API**: FPL Draft API (draft.premierleague.com) + Main FPL API

## Notes

- League data is cached during each session to minimize API calls
- Bench points and fixture data are lazy-loaded when their tabs are accessed
- The app stores your League ID in localStorage for convenience
- Mobile-responsive design for all tables and views
