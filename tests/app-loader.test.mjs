import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadApp } from './helpers/app.mjs';

test('every element init() looks up exists in templates/index.html', (t) => {
  const { elementFields, document } = loadApp(t);
  assert.ok(elementFields.length > 20);
  const missing = elementFields.filter(([, id]) => !document.getElementById(id));
  assert.deepEqual(missing, []);
});

test('loading the script does nothing until the page is ready', (t) => {
  const { document, requests, clock, window } = loadApp(t);
  assert.deepEqual(document.listeners.map((l) => l.type), ['DOMContentLoaded']);
  assert.deepEqual(requests, []);
  assert.deepEqual(clock.pending(), []);
  assert.equal(window.app, undefined);
});
