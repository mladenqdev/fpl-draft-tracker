/**
 * Configuration
 */

export const config = {
  // Default league ID - can be changed via the UI
  LEAGUE_ID: '20295',
  API_BASE_URL: 'https://draft.premierleague.com/api',
  FPL_API_URL: 'https://fantasy.premierleague.com/api',
  PORT: parseInt(process.env.PORT || '5050', 10),

  isConfigured() {
    return !!this.LEAGUE_ID;
  }
};

