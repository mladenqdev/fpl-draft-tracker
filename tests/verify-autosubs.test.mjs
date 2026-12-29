// scripts/verify-autosubs.mjs is the last step of npm test. It only guards
// anything if a wrong projection makes it fail, so it is run here on a copy of
// the project with something broken in it.
import './helpers/env.mjs';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const FILES = [
  'package.json', 'scripts/verify-autosubs.mjs', 'scripts/fixtures/sweep-2025-26.json',
  ...['api-client.js', 'cache.js', 'config.js', 'data-processor.js'].map((name) => `server/${name}`), 'static/legacy/2025-26.json', 'tests/helpers/server-golden.mjs'
];

function runCopy(t, file, change) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'verify-autosubs-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  for (const name of FILES) {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    fs.copyFileSync(path.join(root, name), path.join(dir, name));
  }
  fs.symlinkSync(path.join(root, 'node_modules'), path.join(dir, 'node_modules'), 'junction');
  if (file) {
    const before = fs.readFileSync(path.join(dir, file), 'utf8');
    const after = change(before);
    assert.notEqual(after, before, 'the copy must really be broken');
    fs.writeFileSync(path.join(dir, file), after);
  }
  const { status, stdout, stderr } = spawnSync(process.execPath, ['scripts/verify-autosubs.mjs'], { cwd: dir, encoding: 'utf8' });
  return { status, stdout, stderr };
}

test('the copy passes as it is', (t) => {
  const { status, stdout, stderr } = runCopy(t);
  assert.equal(status, 0, stderr);
  assert.match(stdout, /Checked 114 .*\nALL MATCH/);
});

test('one point of difference in one gameweek makes it fail', (t) => {
  const { status, stdout, stderr } = runCopy(t, 'static/legacy/2025-26.json', (json) => {
    const season = JSON.parse(json);
    season.story.series[0].gw_points[0] += 1;
    return JSON.stringify(season);
  });
  assert.equal(status, 1, stderr);
  assert.match(stdout, /^MISMATCH entry .*\n[^]*\n1 MISMATCHES/);
});

test('so does a projection that replaces nobody', (t) => {
  const { status, stdout, stderr } = runCopy(t, 'server/data-processor.js', (code) =>
    code.replace('const isOut = (p) =>', 'const isOut = (p) => false &&')
  );
  assert.equal(status, 1, stderr);
  assert.match(stdout, /\d+ MISMATCHES/);
});
