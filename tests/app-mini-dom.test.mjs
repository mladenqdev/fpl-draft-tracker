// The small DOM the app-* tests run on, in the points where being kinder than
// a browser would let a broken app pass. Each expectation was checked in Chrome
// (tests/browser/driver.test.mjs runs the same list there).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DOM_CHECKS } from './helpers/dom-checks.mjs';
import { Document } from './helpers/mini-dom.mjs';

for (const [name, html, check, expected] of DOM_CHECKS) {
  test(name, () => {
    const document = new Document('<html><body><div id="host"></div></body></html>');
    const host = document.getElementById('host');
    host.innerHTML = html;
    assert.deepEqual(check(host), expected);
  });
}

test('a tap on what is inside a disabled control does nothing', () => {
  const document = new Document('<html><body><div id="host"></div></body></html>');
  const host = document.getElementById('host');
  host.innerHTML = '<button disabled><span>x</span></button>';
  let heard = 0;
  host.addEventListener('click', () => heard++);
  host.querySelector('span').click();
  assert.equal(heard, 0);
});

test('capturing listeners hear an event first, from the page down, and can keep it from the rest', () => {
  const document = new Document('<html><body><div id="host"><button>x</button></div></body></html>');
  const host = document.getElementById('host');
  const button = host.querySelector('button');
  const heard = [];
  let stop = false;
  button.addEventListener('click', () => heard.push('button'));
  host.addEventListener('click', () => heard.push('host'));
  host.addEventListener('click', () => heard.push('host first'), { capture: true });
  document.addEventListener('click', (e) => (stop ? e.stopPropagation() : heard.push('page first')), true);
  button.click();
  assert.deepEqual(heard, ['page first', 'host first', 'button', 'host']);
  stop = true;
  button.click();
  assert.equal(heard.length, 4);
});
