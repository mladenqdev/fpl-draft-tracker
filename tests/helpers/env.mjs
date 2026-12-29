/**
 * Sandbox every test file runs in. Import it before anything from server/:
 * several server modules read their settings once, at import time.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { format } from 'node:util';
import { fileURLToPath, pathToFileURL } from 'node:url';

const serverDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'server');
const runDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fpl-tracker-tests-'));
process.on('exit', () => fs.rmSync(runDir, { recursive: true, force: true }));

export const LEAGUE_ID = 4242;
export const LINK_STORE = path.join(runDir, 'fpl-link.json');
export const SCOUT_STORE = path.join(runDir, 'scout-teams.json');

for (const name of ['VERCEL', 'SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY', 'FPL_LINK_SECRET', 'PORT']) {
  delete process.env[name];
}
process.env.LEAGUE_ID = String(LEAGUE_ID);
process.env.FPL_LINK_STORE_FILE = LINK_STORE;
process.env.SCOUT_TEAM_STORE_FILE = SCOUT_STORE;

// The server logs every refused request. Kept here instead of printed, so a
// test can also check what was logged. TEST_LOGS=1 prints them.
export const logs = [];
for (const method of ['log', 'error']) {
  const print = console[method].bind(console);
  console[method] = (...args) => {
    logs.push(format(...args));
    if (process.env.TEST_LOGS) print(...args);
  };
}

/**
 * The only way tests load server code. Without the two store variables the
 * modules fall back to files in the repo that hold the owner's real data.
 * A different `instance` gives a second copy with its own module state.
 */
export function importServer(file, { instance } = {}) {
  for (const name of ['FPL_LINK_STORE_FILE', 'SCOUT_TEAM_STORE_FILE']) {
    assert.ok(process.env[name]?.startsWith(runDir + path.sep), `${name} must point into the test directory`);
  }
  const url = pathToFileURL(path.join(serverDir, file)).href;
  return import(instance ? `${url}?instance=${instance}` : url);
}
