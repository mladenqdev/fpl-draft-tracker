/**
 * Configuration
 */

export const config = {
  // League ID for the current season (new leagues get a new id every August).
  // Override without a code change via the LEAGUE_ID env var (e.g. on Vercel).
  LEAGUE_ID: process.env.LEAGUE_ID || '20295',
  API_BASE_URL: 'https://draft.premierleague.com/api',
  FPL_API_URL: 'https://fantasy.premierleague.com/api',
  PORT: parseInt(process.env.PORT || '5050', 10),

  isConfigured() {
    return !!this.LEAGUE_ID;
  }
};

