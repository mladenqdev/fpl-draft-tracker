/**
 * Supabase REST helper. The service role key stays server-side - the
 * browser never talks to Supabase directly.
 */
import axios from 'axios';
import { config } from './config.js';

export async function supabaseRest(pathAndQuery, { method = 'GET', body } = {}) {
  return axios({
    url: `${config.SUPABASE_URL}/rest/v1/${pathAndQuery}`,
    method,
    data: body,
    headers: {
      apikey: config.SUPABASE_SERVICE_ROLE_KEY,
      Authorization: `Bearer ${config.SUPABASE_SERVICE_ROLE_KEY}`,
      'Content-Type': 'application/json',
      Prefer: 'resolution=merge-duplicates,return=minimal'
    },
    timeout: 10000
  });
}
