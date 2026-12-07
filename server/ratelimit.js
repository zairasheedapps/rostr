'use strict';
// In-memory failure counters. 5 failures in 15 minutes lock a key for 15 minutes. Reset through the export only, never a route.
const { httpError } = require('./validate');

const WINDOW = 15 * 60 * 1000;
const hits = new Map(); // key -> { t: [failure times], until }

function check(key) {
  const e = hits.get(key);
  if (e && e.until > Date.now()) {
    throw httpError(429, 'too_many_attempts', 'Too many attempts. Try again later.', { retry_after: Math.ceil((e.until - Date.now()) / 1000) });
  }
}

function fail(key, max = 5) {
  const now = Date.now();
  if (hits.size > 10000) for (const [k, e] of hits) if (e.until < now && !e.t.some(x => now - x < WINDOW)) hits.delete(k);
  const e = hits.get(key) || { t: [], until: 0 };
  e.t = e.t.filter(x => now - x < WINDOW);
  e.t.push(now);
  if (e.t.length >= max) { e.until = now + WINDOW; e.t = []; }
  hits.set(key, e);
}

const clear = (key) => hits.delete(key);
const reset = () => hits.clear();

// One attempt at something guessable. Hosted mode also caps failures per IP (50), so one password can't be tried across many names.
function attempt(mode, ip, key) {
  const keys = [[key, 5]];
  if (mode === 'hosted') keys.push(['ip|' + ip, 50]);
  keys.forEach(([k]) => check(k));
  return { fail: () => keys.forEach(([k, max]) => fail(k, max)), ok: () => clear(key) };
}

module.exports = { check, fail, clear, reset, attempt };
