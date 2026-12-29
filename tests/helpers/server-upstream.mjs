/**
 * Both FPL APIs answered from a table of URLs, with every request recorded.
 * For tests that run the real API client.
 */
import './env.mjs';
import assert from 'node:assert/strict';
import { AxiosError } from 'axios';
import { serveUpstream } from './network.mjs';

export const DRAFT = 'https://draft.premierleague.com/api';
export const FPL = 'https://fantasy.premierleague.com/api';
export const UPDATING_PAGE = '<html><body>The game is being updated.</body></html>';

/** Waits of these lengths pass at once; returns the ones that were skipped. */
export function skipWaits(t, lengths) {
  const realSetTimeout = globalThis.setTimeout;
  const skipped = [];
  globalThis.setTimeout = (fn, ms, ...args) => {
    if (!lengths.includes(ms)) return realSetTimeout(fn, ms, ...args);
    skipped.push(ms);
    return realSetTimeout(fn, 0, ...args);
  };
  t.after(() => {
    globalThis.setTimeout = realSetTimeout;
  });
  return skipped;
}

/** The answer, or an error if it takes too long: a test fails at once instead of hanging. */
export function inTime(answer) {
  let timer;
  const late = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error('still waiting for FPL')), 3000);
  });
  return Promise.race([answer, late]).finally(() => clearTimeout(timer));
}

/**
 * `answers` maps a URL to its JSON (or to a function of the request). A URL
 * in `down` answers 503 (in `downOnce` the next time only), one in `updating`
 * the HTML page FPL shows during its yearly reset, one in `missing` 404. One in
 * `hanging` never answers: advance the clock and call giveUp() to have the
 * requests end whose timeout has passed, as axios would do it. `also` sees
 * every request first (Supabase in route tests).
 */
export function serveFpl(t, answers, { also } = {}) {
  const upstream = {
    answers,
    down: new Set(),
    downOnce: new Set(),
    updating: new Set(),
    missing: new Set(),
    hanging: new Set(),
    unanswered: [],
    requests: [],
    // The client waits 300 ms before it asks a second time
    waits: skipWaits(t, [300]),
    count: (url) => upstream.requests.filter((r) => r.url === url).length,
    /** Until this many requests are waiting for FPL. */
    async waitingFor(number) {
      const started = performance.now();
      while (upstream.unanswered.length < number && performance.now() - started < 5000) {
        await new Promise((resolve) => setImmediate(resolve));
      }
      assert.equal(upstream.unanswered.length, number, 'requests FPL leaves without an answer');
    },
    giveUp() {
      const due = upstream.unanswered.filter((r) => r.until <= Date.now());
      upstream.unanswered = upstream.unanswered.filter((r) => !due.includes(r));
      for (const { request, reject } of due) {
        reject(new AxiosError(request.timeoutErrorMessage || `timeout of ${request.timeout}ms exceeded`, 'ECONNABORTED'));
      }
      return due.length;
    }
  };
  serveUpstream(t, async (request) => {
    const other = await also?.(request);
    if (other) return other;
    upstream.requests.push(request);
    const { url } = request;
    if (upstream.downOnce.delete(url) || upstream.down.has(url)) return { status: 503, data: 'maintenance' };
    if (upstream.missing.has(url)) return { status: 404, data: 'Not found' };
    if (upstream.hanging.has(url)) {
      // Without a timeout axios waits forever
      const until = request.timeout ? Date.now() + request.timeout : Infinity;
      return new Promise((_, reject) => upstream.unanswered.push({ request, reject, until }));
    }
    if (upstream.updating.has(url)) return { status: 200, data: UPDATING_PAGE };
    const answer = upstream.answers[url];
    if (answer === undefined) return undefined;
    return { status: 200, data: typeof answer === 'function' ? answer(request) : answer };
  });
  return upstream;
}
