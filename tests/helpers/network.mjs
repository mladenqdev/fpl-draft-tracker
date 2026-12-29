/**
 * No test reaches the network. Axios is answered by a fake, raw sockets may
 * only go to servers the tests started themselves, and no test opens a port
 * others can see or that was chosen in advance. The server code swallows many
 * upstream errors, so a stray request is also recorded and fails the test it
 * happened in.
 *
 * The npm scripts load this and env.mjs before every test file, so a file
 * that forgets to import them is guarded too.
 */
import './env.mjs';
import assert from 'node:assert/strict';
import net from 'node:net';
import { afterEach } from 'node:test';
import axios, { AxiosError } from 'axios';

let answer = null;
let stray = [];

// The system hands out ports from here on for "any free port": the servers of
// the tests and the test Chrome's DevTools. A dev server (5050) is below.
const FIRST_FREE_PORT = 32768;

function refuse(what) {
  stray.push(what);
  throw new Error(`Unexpected request in a test: ${what}`);
}

function parseBody(data) {
  try {
    return JSON.parse(data);
  } catch {
    return data;
  }
}

axios.defaults.adapter = async (config) => {
  const method = (config.method || 'get').toUpperCase();
  const { timeout, timeoutErrorMessage } = config;
  const request = { method, url: config.url, headers: config.headers, body: parseBody(config.data), timeout, timeoutErrorMessage };
  const result = await answer?.(request);
  if (!result) refuse(`${method} ${config.url}`);

  const response = { statusText: '', headers: {}, config, request: {}, ...result };
  if (config.validateStatus && !config.validateStatus(response.status)) {
    throw new AxiosError(`Request failed with status code ${response.status}`, 'ERR_TEST', config, {}, response);
  }
  return response;
};

const realConnect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function connect(...args) {
  const target = Array.isArray(args[0]) ? args[0][0] : args[0];
  if (target?.host !== '127.0.0.1' || !(Number(target.port) >= FIRST_FREE_PORT)) {
    refuse(`socket to ${target?.host}:${target?.port}`);
  }
  return realConnect.apply(this, args);
};

const realListen = net.Server.prototype.listen;
net.Server.prototype.listen = function listen(...args) {
  const [port, host] = Array.isArray(args[0]) ? [args[0][0].port, args[0][0].host] : args;
  if (port !== 0 || host !== '127.0.0.1') refuse(`listening on ${host}:${port}`);
  return realListen.apply(this, args);
};

afterEach(() => {
  const seen = stray;
  stray = [];
  assert.deepEqual(seen, [], 'the test made requests its fake upstream does not know');
});

/** For the tests of the guard itself, which expect to be refused. */
export function forgetStray() {
  stray = [];
}

/** Answers axios for one test: return `{ status, data }`, or nothing for an unknown URL. */
export function serveUpstream(t, handler) {
  answer = handler;
  t.after(() => {
    answer = null;
  });
}

/** Runs an Express app on a free local port for one test. */
export async function listen(t, app) {
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const { port } = server.address();
  t.after(async () => {
    const closed = new Promise((resolve) => server.close(resolve));
    server.closeAllConnections?.();
    await closed;
  });

  const call = async (path, options) => {
    const res = await fetch(`http://127.0.0.1:${port}${path}`, options);
    return { status: res.status, body: await res.json().catch(() => null) };
  };
  const postRaw = (path, body) =>
    call(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body });
  return { get: (path) => call(path), postRaw, post: (path, body) => postRaw(path, JSON.stringify(body)) };
}
