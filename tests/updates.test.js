'use strict';
const h = require('./helpers');
const fs = require('node:fs');
const path = require('node:path');
const https = require('node:https');
const crypto = require('node:crypto');
const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const { start } = require('../server/main');
const updates = require('../server/updates');
const limiter = require('../server/ratelimit');
const { call } = h;

// Self-signed certificate for 127.0.0.1, test use only (tests/fixtures). Production code has no http: bypass.
const CA = fs.readFileSync(path.join(__dirname, 'fixtures', 'update-ca.pem'));
const KEY = fs.readFileSync(path.join(__dirname, 'fixtures', 'update-key.pem'));
const EXE = crypto.randomBytes(200 * 1024);
const SHA = crypto.createHash('sha256').update(EXE).digest('hex');

let mock, mockPort, srv, app, port, admin, sup, dir;
const seen = [];
let feed = {};
const base = () => `https://127.0.0.1:${mockPort}`;
const goodFeed = (over = {}) => ({ version: '9.0.0', minimum_version: '0.0.1', required_reason: null, notes: ['Faster import'],
  url: `${base()}/redirect`, sha256: SHA, size: EXE.length, page: `${base()}/page`, ...over });

before(async () => {
  mock = https.createServer({ key: KEY, cert: CA }, (req, res) => {
    seen.push({ url: req.url, headers: req.headers });
    if (req.url === '/feed.json') { res.writeHead(200, { 'content-type': 'application/json' }); return res.end(JSON.stringify(feed)); }
    if (req.url === '/redirect') { res.writeHead(302, { location: '/file.exe' }); return res.end(); }
    if (req.url === '/file.exe') { res.writeHead(200); return res.end(EXE); }
    res.writeHead(404); res.end();
  });
  await new Promise(r => mock.listen(0, '127.0.0.1', r));
  mockPort = mock.address().port;

  dir = h.newDir();
  ({ server: srv, app, port } = await start({ port: 0, dir }));
  app.updates.ca = CA;
  app.updates.spawn = (cmd, args) => { app.updates.spawned = [cmd, args]; return { unref() {} }; };
  app.updates.exit = () => {};
  await h.setup(port, { lock: true });
  admin = await h.login(port);
  const u = await call(port, 'POST', '/api/users', { username: 'sup', full_name: 'Sup', password: 'supervisor pass 1', role: 'supervisor' }, admin);
  assert.equal(u.status, 201, JSON.stringify(u.json));
  sup = await h.login(port, 'sup', 'supervisor pass 1');
  assert.equal((await call(port, 'PUT', '/api/settings/updates', { feed_url: `${base()}/feed.json` }, admin)).status, 200);
});
after(() => { srv.closeAllConnections(); srv.close(); mock.close(); app.close(); h.cleanup(); });
beforeEach(() => { limiter.reset(); seen.length = 0; feed = goodFeed(); Object.assign(app.updates, { latest: null, later: false, failed: false, required_closed: false, dl: { phase: 'idle' } }); });

const as = (hd, m, u, b) => call(port, m, u, b, hd);
const waitFor = async (fn) => { for (let i = 0; i < 200; i++) { const v = await fn(); if (v) return v; await new Promise(r => setTimeout(r, 25)); } assert.fail('timed out'); };
const phase = async (want) => waitFor(async () => { const r = await as(admin, 'GET', '/api/updates'); return want.includes(r.json.download.phase) && r.json; });

test('version compare is numeric per part and never calls a bad version newer', () => {
  assert.equal(updates.compare('0.10.0', '0.9.9'), 1);
  assert.equal(updates.compare('1.2.3', '1.2.3'), 0);
  assert.equal(updates.compare('1.2.3', '1.3.0'), -1);
  assert.equal(updates.compare('1.2', '1.0.0'), null);
  assert.equal(updates.compare('v2.0.0', '1.0.0'), null);
  assert.equal(updates.compare('2.0.0-beta', '1.0.0'), null);
});

test('feed parsing: a good feed passes; each bad field is refused', () => {
  const ok = { version: '1.2.3', url: 'https://x.test/a.exe', sha256: 'A'.repeat(64), size: 10, notes: ['x'] };
  const f = updates.parseFeed(JSON.stringify(ok));
  assert.equal(f.sha256, 'a'.repeat(64));
  assert.equal(f.minimum_version, null);
  const bad = [
    ['not json', 'not JSON'],
    [JSON.stringify([1]), 'not an object'],
    [JSON.stringify({ ...ok, version: '1.2' }), 'version'],
    [JSON.stringify({ ...ok, minimum_version: 'x' }), 'minimum_version'],
    [JSON.stringify({ ...ok, url: 'http://x.test/a.exe' }), 'url is not https'],
    [JSON.stringify({ ...ok, page: 'ftp://x' }), 'page'],
    [JSON.stringify({ ...ok, sha256: 'abc' }), 'sha256'],
    [JSON.stringify({ ...ok, size: 0 }), 'size'],
    [JSON.stringify({ ...ok, size: 301 * 1024 * 1024 }), 'size'],
    [JSON.stringify({ ...ok, notes: ['x'.repeat(201)] }), 'notes'],
    [JSON.stringify({ ...ok, notes: Array(11).fill('x') }), 'notes'],
    [JSON.stringify({ ...ok, required_reason: 'x'.repeat(301) }), 'required_reason'],
    [JSON.stringify({ ...ok, notes: ['x'.repeat(200)], pad: 'y'.repeat(65 * 1024) }), '64 KB'],
  ];
  for (const [text, msg] of bad) assert.throws(() => updates.parseFeed(text), new RegExp(msg), text.slice(0, 60));
});

test('check sends only the version: GET, no query, no cookie, User-Agent Rostr/<version>', async () => {
  const r = await as(admin, 'POST', '/api/updates/check');
  assert.equal(r.status, 200);
  assert.equal(r.json.available, true);
  assert.equal(r.json.latest.version, '9.0.0');
  assert.equal(seen.length, 1);
  assert.equal(seen[0].url, '/feed.json');
  assert.equal(seen[0].headers['user-agent'], `Rostr/${updates.VERSION}`);
  assert.equal(seen[0].headers.cookie, undefined);
  assert.deepEqual(Object.keys(seen[0].headers).sort(), ['connection', 'host', 'user-agent']);
});

test('a failed or bad check is quiet: kept as last_error, no notice, the app works', async () => {
  feed = { version: 'nope' };
  let r = await as(admin, 'POST', '/api/updates/check');
  assert.equal(r.status, 200);
  assert.match(r.json.last_error, /version/);
  assert.equal(r.json.available, false);
  assert.equal(r.json.latest, null);
  await as(admin, 'PUT', '/api/settings/updates', { feed_url: 'https://127.0.0.1:1/feed.json' }); // nothing listens there
  r = await as(admin, 'POST', '/api/updates/check');
  assert.equal(r.status, 200);
  assert.ok(r.json.last_error);
  assert.equal((await as(admin, 'GET', '/api/dashboard')).status, 200);
  await as(admin, 'PUT', '/api/settings/updates', { feed_url: `${base()}/feed.json` });
});

test('minimum version: below it is required, at it is not; supervisors see only { required }', async () => {
  feed = goodFeed({ minimum_version: '8.0.0', required_reason: 'Security fix' });
  let r = await as(admin, 'POST', '/api/updates/check');
  assert.equal(r.json.required, true);
  assert.equal(r.json.latest.required_reason, 'Security fix');
  assert.equal(r.json.required_closable, false);
  assert.equal((await as(admin, 'POST', '/api/updates/dismiss', { what: 'required' })).status, 409);
  assert.deepEqual((await as(sup, 'GET', '/api/updates')).json, { required: true });
  feed = goodFeed({ minimum_version: updates.VERSION });
  r = await as(admin, 'POST', '/api/updates/check');
  assert.equal(r.json.required, false);
  assert.deepEqual((await as(sup, 'GET', '/api/updates')).json, { required: false });
});

test('supervisors cannot check, change settings, download or install', async () => {
  for (const [m, u, b] of [['POST', '/api/updates/check'], ['PUT', '/api/settings/updates', { auto: false }], ['POST', '/api/updates/download'],
    ['POST', '/api/updates/install'], ['POST', '/api/updates/dismiss', { what: 'later' }]]) {
    assert.equal((await as(sup, m, u, b)).status, 403, u);
  }
});

test('settings: feed must be https; off switch saved', async () => {
  assert.equal((await as(admin, 'PUT', '/api/settings/updates', { feed_url: 'http://example.com/f.json' })).status, 400);
  assert.equal((await as(admin, 'PUT', '/api/settings/updates', { auto: 'no' })).status, 400);
  const r = await as(admin, 'PUT', '/api/settings/updates', { auto: false });
  assert.equal(r.json.auto, false);
  assert.equal((await as(admin, 'PUT', '/api/settings/updates', { auto: true })).json.auto, true);
});

test('off switch: the timer sends nothing while off, and checks once it is on', async () => {
  await as(admin, 'PUT', '/api/settings/updates', { auto: false });
  updates.startTimer(app, { first: 10 });
  await new Promise(r => setTimeout(r, 150));
  assert.equal(seen.length, 0);
  await as(admin, 'PUT', '/api/settings/updates', { auto: true });
  updates.startTimer(app, { first: 10 });
  await waitFor(() => seen.length === 1);
  updates.stopTimer(app);
});

test('"Later" hides the notice until restart; Settings still shows the version', async () => {
  await as(admin, 'POST', '/api/updates/check');
  const r = await as(admin, 'POST', '/api/updates/dismiss', { what: 'later' });
  assert.equal(r.json.later, true);
  assert.equal(r.json.available, true);
});

test('download: backup first, follows the https redirect, checks SHA-256, then ready', async () => {
  await as(admin, 'POST', '/api/updates/check');
  const r = await as(admin, 'POST', '/api/updates/download');
  assert.equal(r.status, 202);
  const s = await phase(['ready', 'error']);
  assert.equal(s.download.phase, 'ready', JSON.stringify(s.download));
  assert.match(s.download.backup, /^rostr-\d{4}-\d{2}-\d{2}_\d{6}-pre-update(-\d+)?\.db$/);
  assert.ok(fs.existsSync(path.join(dir, 'backups', s.download.backup)));
  assert.equal(s.download.received, EXE.length);
  assert.deepEqual(seen.map(x => x.url), ['/feed.json', '/redirect', '/file.exe']);
  assert.equal(s.download.file, undefined); // the path stays on the server
  const file = path.join(dir, 'updates', 'Rostr-9.0.0.exe');
  assert.deepEqual(fs.readFileSync(file), EXE);
  const b = await as(admin, 'GET', '/api/backups');
  assert.ok(b.json.some(x => x.kind === 'pre-update'));
});

test('a SHA-256 mismatch is refused, the file deleted, and the required sheet becomes closable', async () => {
  feed = goodFeed({ sha256: 'f'.repeat(64), minimum_version: '8.0.0' });
  await as(admin, 'POST', '/api/updates/check');
  await as(admin, 'POST', '/api/updates/download');
  const s = await phase(['ready', 'error']);
  assert.equal(s.download.phase, 'error');
  assert.equal(s.download.check_failed, true);
  assert.match(s.download.error, /did not match/);
  assert.deepEqual(fs.readdirSync(path.join(dir, 'updates')), []);
  assert.equal((await as(admin, 'POST', '/api/updates/install')).status, 409);
  assert.equal(s.required_closable, true);
  assert.equal((await as(admin, 'POST', '/api/updates/dismiss', { what: 'required' })).json.required_closed, true);
});

test('a file of another size than the feed says is refused', async () => {
  feed = goodFeed({ size: 1000 });
  await as(admin, 'POST', '/api/updates/check');
  await as(admin, 'POST', '/api/updates/download');
  const s = await phase(['ready', 'error']);
  assert.equal(s.download.phase, 'error');
  assert.deepEqual(fs.readdirSync(path.join(dir, 'updates')), []);
});

test('install when not packaged: shows the file, no restart', async () => {
  await as(admin, 'POST', '/api/updates/check');
  await as(admin, 'POST', '/api/updates/download');
  await phase(['ready']);
  const r = await as(admin, 'POST', '/api/updates/install');
  assert.equal(r.status, 200);
  assert.equal(r.json.reveal, path.join(dir, 'updates', 'Rostr-9.0.0.exe'));
  assert.equal(app.updates.spawned[0], 'explorer.exe');
});

test('swap script: waits for the pid, keeps the old exe, rolls back if a move fails', () => {
  const s = updates.swapScript({ pid: 4242, exe: 'C:\\Apps\\Rostr.exe', next: 'C:\\Data\\updates\\Rostr-9.0.0.exe' });
  assert.match(s, /Wait-Process -Id 4242 -Timeout 30/);
  assert.doesNotMatch(s, /tasklist/);
  assert.match(s, /move \/y "C:\\Apps\\Rostr\.exe" "C:\\Apps\\Rostr\.old\.exe" >nul \|\| goto fail/);
  assert.match(s, /move \/y "C:\\Data\\updates\\Rostr-9\.0\.0\.exe" "C:\\Apps\\Rostr\.exe" >nul \|\| goto back/);
  assert.match(s, /:back\r\nmove \/y "C:\\Apps\\Rostr\.old\.exe" "C:\\Apps\\Rostr\.exe"/);
  assert.ok(s.includes('\r\n'));
  assert.doesNotMatch(s, /timeout \/t/);
});

test('hosted mode: no download or install; required can be closed', async () => {
  app.mode = 'hosted';
  try {
    feed = goodFeed({ minimum_version: '8.0.0' });
    const r = await as(admin, 'POST', '/api/updates/check');
    assert.equal(r.json.required_closable, true);
    assert.equal((await as(admin, 'POST', '/api/updates/download')).status, 404);
    assert.equal((await as(admin, 'POST', '/api/updates/install')).status, 404);
  } finally { app.mode = 'local'; }
});

test('the Microsoft Store copy: no download or install; required can be closed', async () => {
  process.env.ROSTR_STORE = '1';
  try {
    feed = goodFeed({ minimum_version: '8.0.0' });
    const r = await as(admin, 'POST', '/api/updates/check');
    assert.equal(r.json.store, true);
    assert.equal(r.json.required_closable, true);
    assert.equal((await as(admin, 'POST', '/api/updates/download')).status, 404);
    assert.equal((await as(admin, 'POST', '/api/updates/install')).status, 404);
    assert.equal((await as(admin, 'POST', '/api/updates/dismiss', { what: 'required' })).status, 200);
  } finally { delete process.env.ROSTR_STORE; }
});

test('"What\'s new" shows once after the version goes up', async () => {
  app.db.prepare("UPDATE settings SET value = '0.0.1' WHERE key = 'last_run_version'").run();
  const fake = { getDb: () => app.db, dir };
  updates.init(fake);
  assert.equal(fake.updates.whats_new.version, updates.VERSION);
  assert.ok(Array.isArray(fake.updates.whats_new.notes));
  updates.init(fake); // last_run_version is now current: no notice on the next start
  assert.equal(fake.updates.whats_new, null);
});
