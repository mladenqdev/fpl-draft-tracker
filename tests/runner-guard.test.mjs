// What every test file gets without importing anything: npm test loads the
// guards before it. This file imports no helper at the top on purpose, so it fails when
// run on its own without them.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

// Checked first: without the guard these tests would really open the port
const needsGuard = () => assert.match(net.Socket.prototype.connect.toString(), /refuse/, 'run the tests with npm test');
// The guard also fails the test a refused request happened in
const forget = async () => (await import('./helpers/network.mjs')).forgetStray();

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

test('the local stores point outside the repository', () => {
  for (const name of ['FPL_LINK_STORE_FILE', 'SCOUT_TEAM_STORE_FILE']) {
    assert.ok(process.env[name], `${name}: run the tests with npm test`);
    assert.ok(!path.resolve(process.env[name]).startsWith(root + path.sep), name);
  }
});

test('no settings of this machine reach the server code', () => {
  for (const name of ['VERCEL', 'SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY', 'FPL_LINK_SECRET', 'PORT']) {
    assert.equal(process.env[name], undefined, name);
  }
});

test('a server cannot take the port of the app or be seen from outside', async () => {
  needsGuard();
  for (const [port, host] of [[5050, '0.0.0.0'], [5050, '127.0.0.1'], [0, '0.0.0.0'], [0]]) {
    assert.throws(() => net.createServer().listen(port, host), /Unexpected request in a test: listening/, `${host}:${port}`);
  }
  await forget();
});

test('the owner\'s server and the internet cannot be reached', async () => {
  needsGuard();
  for (const [port, host] of [[5050, '127.0.0.1'], [443, 'draft.premierleague.com']]) {
    assert.throws(() => net.connect({ port, host }), /Unexpected request in a test: socket/, host);
  }
  await forget();
});

test('every npm script that runs tests loads both guards', () => {
  const { scripts } = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  const running = Object.entries(scripts).filter(([, command]) => command.includes('--test'));
  assert.deepEqual(running.map(([name]) => name).sort(), ['coverage', 'test', 'test:browser']);
  for (const [name, command] of running) {
    assert.match(command, /--import \.\/tests\/helpers\/env\.mjs --import \.\/tests\/helpers\/network\.mjs .*--test/, name);
  }
  // A test that never ends must fail, not hang the run, whatever it left open.
  // The browser tests have a timeout of their own.
  for (const name of ['test', 'coverage']) assert.match(scripts[name], /--test-timeout=\d+ --test-force-exit/, name);
});
