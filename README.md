# FPL Draft Tracker

A web application to track your Fantasy Premier League Draft league standings and analyze monthly performance.

## Features

- **League Standings**: View current league standings with rank movements, W-D-L records, and total points
- **Monthly Stats**: See who scored the most points each month (October, November, etc.)
- **Automatic Updates**: Data fetched directly from the FPL Draft API

## Setup

### 1. Install Dependencies

```bash
cd draft-fpl
pip install -r requirements.txt
```

### 2. Configure Your League

Create a `.env` file in the project root:

```bash
# Your FPL Draft League ID (found in the URL when viewing your league)
LEAGUE_ID=12345
```

**Finding your League ID:**

1. Go to [draft.premierleague.com](https://draft.premierleague.com)
2. Log in and navigate to your league
3. The URL will look like: `https://draft.premierleague.com/league/12345/standings`
4. Your League ID is `12345`

### 3. Authentication (Optional)

The FPL Draft API allows public access to most league data. However, if you encounter authentication issues:

1. Log in to [draft.premierleague.com](https://draft.premierleague.com)
2. Open browser DevTools (F12) → Application → Cookies
3. Copy the `pl_profile` cookie value
4. Add to your `.env` file:

```bash
PL_PROFILE=your_cookie_value_here
```

### 4. Run the Application

```bash
python app.py
```

The app will start at `http://localhost:5000`

## Usage

1. Open `http://localhost:5000` in your browser
2. Enter your League ID (or it will auto-load from `.env`)
3. Click "Load" to fetch your league data
4. Switch between "Standings" and "Monthly Stats" tabs

## API Endpoints

| Endpoint                         | Description                    |
| -------------------------------- | ------------------------------ |
| `GET /api/league/<id>/info`      | Get league name and basic info |
| `GET /api/league/<id>/standings` | Get current standings          |
| `GET /api/league/<id>/monthly`   | Get monthly points breakdown   |
| `GET /api/gameweek/current`      | Get current gameweek number    |

## Project Structure

```
draft-fpl/
├── app.py              # Flask application
├── api_client.py       # FPL Draft API client
├── config.py           # Configuration management
├── requirements.txt    # Python dependencies
├── templates/
│   └── index.html      # Main HTML template
└── static/
    ├── styles.css      # Styling
    └── app.js          # Frontend JavaScript
```

## Notes

- League data is cached during each session to minimize API calls
- Monthly stats calculation fetches history for each team (may take a few seconds)
- The app stores your League ID in localStorage for convenience
