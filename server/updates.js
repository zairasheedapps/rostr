'use strict';
// Update notices (docs/UPDATES-SPEC.md). Checks an HTTPS release feed at start and once a day, sending only
// "User-Agent: Rostr/<version>". On a manager's tap: backup, download from the feed's url only, SHA-256 check,
// then swap the exe (packaged Rostr) or show the file (anything else). Never updates without that tap.
const fs = require('node:fs');
const path = require('node:path');
const https = require('node:https');
const crypto = require('node:crypto');
const childProcess = require('node:child_process');
const { httpError } = require('./validate');
const { isStore } = require('./store');
const backup = require('./backup');

const VERSION = require('../package.json').version;
const RELEASE_NOTES = require('../release-notes.json');
const DEFAULT_FEED = 'https://github.com/zairasheedapps/rostr/releases/latest/download/latest.json';
const FEED_MAX = 64 * 1024;
const EXE_MAX = 300 * 1024 * 1024;
const DAY = 86400e3;

// ---- versions and feed ----

const VER_RE = /^(\d{1,6})\.(\d{1,6})\.(\d{1,6})$/;
// -1, 0 or 1; null when either side is not x.y.z (never "newer").
function compare(a, b) {
  const x = VER_RE.exec(a), y = VER_RE.exec(b);
  if (!x || !y) return null;
  for (let i = 1; i <= 3; i++) if (Number(x[i]) !== Number(y[i])) return Number(x[i]) > Number(y[i]) ? 1 : -1;
  return 0;
}

const isHttps = (u) => { try { return new URL(u).protocol === 'https:'; } catch { return false; } };

// Strict: anything odd throws, and the caller keeps the message as last_error.
function parseFeed(text) {
  if (Buffer.byteLength(text) > FEED_MAX) throw new Error('feed is larger than 64 KB');
  let f;
  try { f = JSON.parse(text); } catch { throw new Error('feed is not JSON'); }
  if (!f || typeof f !== 'object' || Array.isArray(f)) throw new Error('feed is not an object');
  if (!VER_RE.test(f.version)) throw new Error('feed version is not x.y.z');
  if (f.minimum_version != null && !VER_RE.test(f.minimum_version)) throw new Error('feed minimum_version is not x.y.z');
  if (!isHttps(f.url)) throw new Error('feed url is not https');
  if (f.page != null && !isHttps(f.page)) throw new Error('feed page is not https');
  if (typeof f.sha256 !== 'string' || !/^[0-9a-fA-F]{64}$/.test(f.sha256)) throw new Error('feed sha256 is not 64 hex characters');
  if (!Number.isInteger(f.size) || f.size <= 0 || f.size > EXE_MAX) throw new Error('feed size is not a whole number up to 300 MB');
  const notes = f.notes ?? [];
  if (!Array.isArray(notes) || notes.length > 10 || notes.some(n => typeof n !== 'string' || n.length > 200)) throw new Error('feed notes are not up to 10 short lines');
  if (f.required_reason != null && (typeof f.required_reason !== 'string' || f.required_reason.length > 300)) throw new Error('feed required_reason is too long');
  return { version: f.version, minimum_version: f.minimum_version ?? null, required_reason: f.required_reason ?? null, notes,
    url: f.url, sha256: f.sha256.toLowerCase(), size: f.size, page: f.page ?? null };
}

// GET over HTTPS only, following up to 5 redirects that stay on https. Resolves with the response stream.
// opts.ca is for tests (a self-signed mock); production trusts the system store.
function get(url, opts = {}, hops = 5) {
  return new Promise((resolve, reject) => {
    if (!isHttps(url)) return reject(new Error('only https addresses are allowed'));
    const req = https.get(url, { headers: { 'user-agent': `Rostr/${VERSION}` }, ca: opts.ca, signal: opts.signal, timeout: opts.timeout ?? 10000 }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume();
        if (!hops) return reject(new Error('too many redirects'));
        return get(new URL(res.headers.location, url).href, opts, hops - 1).then(resolve, reject);
      }
      if (res.statusCode !== 200) { res.resume(); return reject(new Error(`the server answered ${res.statusCode}`)); }
      resolve(res);
    });
    req.on('timeout', () => req.destroy(new Error('timed out')));
    req.on('error', reject);
  });
}

async function getText(url, opts, max) {
  const res = await get(url, opts);
  let size = 0; const chunks = [];
  for await (const c of res) { size += c.length; if (size > max) { res.destroy(); throw new Error('feed is larger than 64 KB'); } chunks.push(c); }
  return Buffer.concat(chunks).toString('utf8');
}

// ---- settings and state ----

const getSetting = (db, key) => db.prepare('SELECT value FROM settings WHERE key = ?').get(key)?.value ?? null;
const setSetting = (db, key, value) => db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, value);
const autoOn = (app) => getSetting(app.getDb(), 'updates_auto') !== '0';
const feedUrl = (app) => getSetting(app.getDb(), 'update_feed_url') || DEFAULT_FEED;

// app.updates lives in memory: "Later" and closed sheets last until the next launch. Called by createApp.
function init(app) {
  const db = app.getDb();
  const last = getSetting(db, 'last_run_version');
  app.updates = { latest: null, checked_at: getSetting(db, 'update_checked_at'), last_error: null, later: false, required_closed: false,
    whats_new: last && compare(VERSION, last) === 1 ? { version: VERSION, notes: RELEASE_NOTES[VERSION] || [] } : null,
    dl: { phase: 'idle' }, timer: null, ca: undefined, abort: null,
    spawn: childProcess.spawn, exit: () => { app.close(); process.exit(0); }, // swapped out by tests
    exe: app.mode === 'local' && !isStore() ? exeTarget() : null }; // once: the check writes a probe file
  if (last !== VERSION) setSetting(db, 'last_run_version', VERSION);
}

const isNewer = (u) => !!u.latest && compare(u.latest.version, VERSION) === 1;
const isRequired = (u) => !!u.latest?.minimum_version && compare(VERSION, u.latest.minimum_version) === -1;

async function check(app) {
  const u = app.updates;
  try {
    u.latest = parseFeed(await getText(feedUrl(app), { ca: u.ca }, FEED_MAX));
    u.last_error = null;
    u.checked_at = new Date().toISOString();
    setSetting(app.getDb(), 'update_checked_at', u.checked_at);
  } catch (e) {
    if (u.last_error !== e.message) console.warn('update check failed:', e.message); // once per distinct error, then quiet
    u.last_error = e.message;
  }
}

// First check after `first` ms, then daily. Both are skipped while the off switch is off. Started by main.js only.
// The Store copy does not check at all: the Store keeps it up to date.
function startTimer(app, { first = 15000 } = {}) {
  if (isStore()) return;
  stopTimer(app);
  const tick = () => { if (autoOn(app)) check(app); };
  const t1 = setTimeout(tick, first); t1.unref();
  const t2 = setInterval(tick, DAY); t2.unref();
  app.updates.timer = [t1, t2];
}
function stopTimer(app) {
  if (app.updates?.timer) for (const t of app.updates.timer) clearTimeout(t);
  if (app.updates) app.updates.timer = null;
  if (app.updates?.abort) app.updates.abort.abort();
}

// ---- install: self-replace for a packaged exe, else show the file ----

function exeTarget() {
  let sea = false;
  try { sea = require('node:sea').isSea(); } catch { /* older node: not packaged */ }
  if (!sea || process.platform !== 'win32') return null;
  const exe = process.execPath;
  if (/["%^&]/.test(exe)) return null; // keep the batch file's quoting trivially safe
  try { const probe = path.join(path.dirname(exe), `.rostr-write-test-${process.pid}`); fs.writeFileSync(probe, ''); fs.rmSync(probe); } catch { return null; }
  return exe;
}

// The batch file that waits for Rostr to exit, keeps the old exe as <name>.old.exe, moves the new one in and starts it.
// If a move fails, the old exe goes back and starts instead.
function swapScript({ pid, exe, next }) {
  const old = exe.replace(/\.exe$/i, '') + '.old.exe';
  // Detached, there is no console: tasklist prints nothing and timeout.exe fails at once, so wait with PowerShell.
  return ['@echo off',
    `powershell -NoProfile -NonInteractive -Command "Wait-Process -Id ${pid} -Timeout 30 -ErrorAction SilentlyContinue"`,
    'ping -n 2 127.0.0.1 >nul',
    `if exist "${old}" del /f /q "${old}"`,
    `move /y "${exe}" "${old}" >nul || goto fail`,
    `move /y "${next}" "${exe}" >nul || goto back`,
    `start "" "${exe}"`, 'exit /b 0', ':back', `move /y "${old}" "${exe}" >nul`, ':fail', `start "" "${exe}"`, 'exit /b 1', ''].join('\r\n');
}

// ---- download ----

const upDir = (app) => path.join(app.dir, 'updates');

async function runDownload(app) {
  const u = app.updates, f = u.latest;
  const fail = (msg, extra = {}) => { u.dl = { ...u.dl, phase: 'error', error: msg, ...extra }; u.failed = true; };
  u.dl = { phase: 'backup', version: f.version, total: f.size, received: 0 };
  try { u.dl.backup = backup.make(app, 'pre-update'); } catch (e) { return fail(`Rostr couldn't save a backup, so it didn't download anything. ${e.message}`); }
  u.dl.phase = 'downloading';
  const dir = upDir(app);
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  const part = path.join(dir, `Rostr-${f.version}.exe.part`);
  const hash = crypto.createHash('sha256');
  u.abort = new AbortController();
  try {
    const res = await get(f.url, { ca: u.ca, signal: u.abort.signal, timeout: 30000 });
    const out = fs.createWriteStream(part);
    try {
      for await (const c of res) {
        u.dl.received += c.length;
        if (u.dl.received > f.size + 1024 * 1024) { res.destroy(); throw new Error('the download is larger than the release says'); }
        hash.update(c);
        if (!out.write(c)) await new Promise(r => out.once('drain', r));
      }
    } finally { await new Promise(r => out.end(r)); }
  } catch (e) {
    fs.rmSync(part, { force: true });
    if (u.abort?.signal.aborted) { u.dl = { phase: 'idle' }; u.abort = null; return; }
    u.abort = null;
    return fail(`The download stopped: ${e.message}. Nothing was installed.`);
  }
  u.abort = null;
  u.dl.phase = 'verifying';
  if (u.dl.received !== f.size || hash.digest('hex') !== f.sha256) {
    fs.rmSync(part, { force: true });
    return fail('The file did not match the fingerprint published with this release, so Rostr deleted it. Nothing was installed.', { check_failed: true });
  }
  const file = part.replace(/\.part$/, '');
  fs.renameSync(part, file);
  u.dl = { ...u.dl, phase: 'ready', file };
}

// ---- API ----

function state(c) {
  const u = c.app.updates;
  if (c.user.role !== 'manager') return { required: isRequired(u) };
  const show = isNewer(u) || isRequired(u);
  const { file, ...dl } = u.dl;
  return {
    current: VERSION, mode: c.mode, store: isStore(), auto: autoOn(c.app), feed_url: feedUrl(c.app), default_feed_url: DEFAULT_FEED,
    checked_at: u.checked_at, last_error: u.last_error,
    latest: show ? u.latest : null, available: isNewer(u), required: isRequired(u),
    later: u.later, required_closable: u.failed === true || c.mode === 'hosted' || isStore(), required_closed: u.required_closed,
    download: dl, can_self_install: c.mode === 'local' && !!u.exe, whats_new: u.whats_new,
  };
}

async function checkNow(c) { await check(c.app); return state(c); }

function dismiss(c) {
  const u = c.app.updates, what = c.body.what;
  if (what === 'later') u.later = true;
  else if (what === 'whats_new') u.whats_new = null;
  else if (what === 'required') {
    if (!(u.failed || c.mode === 'hosted' || isStore())) throw httpError(409, 'update_required', 'This update is needed before Rostr can go on');
    u.required_closed = true;
  } else throw httpError(400, 'invalid_value', 'what must be later, whats_new or required');
  return state(c);
}

function saveSettings(c) {
  const { auto, feed_url } = c.body;
  if (auto !== undefined && typeof auto !== 'boolean') throw httpError(400, 'invalid_value', 'auto must be true or false');
  if (feed_url !== undefined) {
    if (typeof feed_url !== 'string' || feed_url.length > 500 || (feed_url && !isHttps(feed_url))) throw httpError(400, 'invalid_value', 'The update feed must be an https address');
  }
  const db = c.app.getDb();
  if (auto !== undefined) setSetting(db, 'updates_auto', auto ? '1' : '0');
  if (feed_url !== undefined) setSetting(db, 'update_feed_url', feed_url.trim());
  return state(c);
}

const localOnly = (c) => {
  if (c.mode !== 'local' || isStore()) throw httpError(404, 'not_available', isStore() ? 'The Microsoft Store installs updates' : 'Updates are installed by whoever runs this server');
};

function download(c) {
  localOnly(c);
  const u = c.app.updates;
  if (!isNewer(u) && !isRequired(u)) throw httpError(409, 'no_update', 'There is no newer version to download');
  if (['backup', 'downloading', 'verifying'].includes(u.dl.phase)) throw httpError(409, 'busy', 'An update is already downloading');
  runDownload(c.app).catch(e => { u.dl = { phase: 'error', error: e.message }; u.failed = true; });
  return state(c);
}

function cancel(c) {
  localOnly(c);
  const u = c.app.updates;
  if (u.abort) u.abort.abort();
  return state(c);
}

function install(c) {
  localOnly(c);
  const u = c.app.updates;
  if (u.dl.phase !== 'ready' || !fs.existsSync(u.dl.file)) throw httpError(409, 'not_ready', 'Download and check the update first');
  const exe = u.exe;
  if (!exe) {
    try { u.spawn('explorer.exe', [`/select,${u.dl.file}`], { detached: true, stdio: 'ignore' }).unref(); } catch { /* the path is shown on screen anyway */ }
    return { reveal: u.dl.file };
  }
  const script = path.join(upDir(c.app), 'swap.cmd');
  fs.writeFileSync(script, swapScript({ pid: process.pid, exe, next: u.dl.file }));
  u.spawn('cmd.exe', ['/c', script], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
  setTimeout(u.exit, 300); // after the reply is sent
  return { restarting: true };
}

module.exports = { VERSION, DEFAULT_FEED, compare, parseFeed, swapScript, init, check, startTimer, stopTimer, state, checkNow, dismiss, saveSettings, download, cancel, install };
