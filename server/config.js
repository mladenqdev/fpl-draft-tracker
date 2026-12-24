/**
 * Configuration
 */

export const config = {
  // League ID for the current season (new leagues get a new id every August).
  // Override without a code change via the LEAGUE_ID env var (e.g. on Vercel).
  LEAGUE_ID: process.env.LEAGUE_ID || '390',
  API_BASE_URL: 'https://draft.premierleague.com/api',
  FPL_API_URL: 'https://fantasy.premierleague.com/api',
  PORT: parseInt(process.env.PORT || '5050', 10),

  // Push notifications (Supabase-backed). The service role key is the only
  // real secret and must come from the env; the VAPID public key is safe to
  // ship to clients, so it has a baked-in default and works without env vars.
  SUPABASE_URL: process.env.SUPABASE_URL || '',
  SUPABASE_SERVICE_ROLE_KEY: process.env.SUPABASE_SERVICE_ROLE_KEY || '',
  VAPID_PUBLIC_KEY:
    process.env.VAPID_PUBLIC_KEY ||
    'BOrxKyMdO5zd2o7LdH1bCjbZnXS-wTDuWmJSBRBMZzW6GepnJbQEsSVQY0NUFbtONgeXdnToaodgUGrQpTicYsc',

  // Connect FPL: encrypts the stored FPL tokens (see fpl-link.js). At least
  // 32 characters; without it the feature stays off on the deployment.
  FPL_LINK_SECRET: process.env.FPL_LINK_SECRET || '',

  pushConfigured() {
    return !!this.SUPABASE_URL && !!this.SUPABASE_SERVICE_ROLE_KEY;
  }
};

