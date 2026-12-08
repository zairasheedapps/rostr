'use strict';
const h = require('./helpers');
const fs = require('node:fs');
const path = require('node:path');
const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');
const { start } = require('../server/main');
const backup = require('../server/backup');
const limiter = require('../server/ratelimit');
const { call } = h;

let srv, app, port, admin, dir;
before(async () => {
  dir = h.newDir();
  ({ server: srv, app, port } = await start({ port: 0, dir }));
  const s = await h.setup(port, { lock: true });
  h.codes = [s.recovery_code];
  admin = await h.login(port);
});
after(() => { srv.closeAllConnections(); srv.close(); app.close(); h.cleanup(); });
beforeEach(() => limiter.reset());

const as = (hd, m, u, b) => call(port, m, u, b, hd);
const bdir = () => path.join(dir, 'backups');
const employees = () => app.db.prepare('SELECT staff_id FROM employees ORDER BY staff_id').all().map(r => r.staff_id);
const NAME = /^rostr-\d{4}-\d{2}-\d{2}_\d{6}(-manual|-pre-restore)?(-\d+)?\.db$/;

test('an automatic backup is made at start; the list shows name, size, created_at, kind', async () => {
  const r = await as(admin, 'GET', '/api/backups');
  assert.equal(r.status, 200);
  assert.equal(r.json.length, 1);
  assert.match(r.json[0].name, NAME);
  assert.equal(r.json[0].kind, 'automatic');
  assert.ok(r.json[0].size > 0);
  assert.ok(!Number.isNaN(Date.parse(r.json[0].created_at)));
  backup.autoIfDue(app);
  assert.equal(backup.list(app).length, 1, 'not made again while the last one is recent');
});

test('the newest 14 automatic backups are kept; a manual backup works and is not counted', async () => {
  const m = await as(admin, 'POST', '/api/backups');
  assert.equal(m.status, 201);
  assert.match(m.json.name, /-manual/);
  for (let i = 0; i < 16; i++) backup.make(app, 'automatic'); // several in the same second get -2, -3 ...
  const l = backup.list(app);
  assert.equal(l.filter(b => b.kind === 'automatic').length, 14);
  assert.equal(l.filter(b => b.kind === 'manual').length, 1);
  assert.ok(l.some(b => /-\d+\.db$/.test(b.name) && b.kind === 'automatic'), 'a same-second name got a suffix');
  assert.equal(new Set(l.map(b => b.name)).size, l.length);
  assert.ok(fs.readdirSync(bdir()).every(n => NAME.test(n)), 'no stray files');
  for (let i = 0; i < 19; i++) backup.make(app, 'manual');
  const full = await as(admin, 'POST', '/api/backups');
  assert.equal(full.status, 409);
  assert.equal(full.json.code, 'limit_reached');
  assert.equal(backup.list(app).filter(b => b.kind === 'automatic').length, 14, 'manual ones never push out the automatic ones');
  for (const b of backup.list(app).filter(b => b.kind === 'manual').slice(1)) fs.rmSync(path.join(bdir(), b.name));
});

test('bad names are refused: path tricks, wrong pattern, missing file', async () => {
  for (const verb of ['restore', 'download']) {
    const call_ = (n) => as(admin, verb === 'restore' ? 'POST' : 'GET', `/api/backups/${n}/${verb}`, verb === 'restore' ? {} : undefined);
    for (const n of ['..%2Fx', '..%2F..%2Frostr.db', 'C%3A%5Cwindows%5Cx.db', '%2Fetc%2Fpasswd', 'rostr-1.db', 'x.db', 'rostr-2020-01-01_000000.db.bak']) {
      const r = await call_(n);
      assert.ok(r.status === 400 || r.status === 404, `${verb} ${n} -> ${r.status}`);
      assert.notEqual(r.status, 200);
    }
    assert.equal((await call_('rostr-2020-01-01_000000.db')).status, 404, 'right pattern, no such file');
  }
  assert.equal((await as(admin, 'POST', '/api/backups/../x/restore', {})).status, 404);
  assert.equal(employees().length, 0);
});

test('download returns the file after the name check', async () => {
  const name = backup.list(app)[0].name;
  const r = await h.raw(port, `/api/backups/${name}/download`, admin);
  assert.equal(r.status, 200);
  assert.equal(r.body.toString('latin1', 0, 15), 'SQLite format 3');
  assert.match(r.headers['content-disposition'], /attachment; filename="rostr-/);
  assert.equal((await h.raw(port, `/api/backups/${name}/download`)).status, 401);
});

test('restore: pre-restore backup, exact data back (with uncheckpointed WAL), sessions gone, recovery code rotated, no restart', async () => {
  await as(admin, 'POST', '/api/employees', { staff_id: 'A1', name: 'Alpha' });
  const kept = (await as(admin, 'POST', '/api/backups')).json.name;
  await as(admin, 'POST', '/api/employees', { staff_id: 'B2', name: 'Beta' });
  await as(admin, 'POST', '/api/sites', { name: 'After' });
  assert.equal(app.db.prepare('PRAGMA journal_mode').get().journal_mode, 'wal');
  assert.ok(fs.existsSync(path.join(dir, 'rostr.db-wal')), 'the WAL is open');
  const other = (await as(admin, 'POST', '/api/users', { username: 'second', full_name: 'Second', role: 'viewer', password: 'second pass 1' })).json;
  const sec = await h.login(port, 'second', 'second pass 1');
  const oldHash = app.db.prepare("SELECT value FROM settings WHERE key = 'recovery_hash'").get().value;
  assert.deepEqual(employees(), ['A1', 'B2']);

  const r = await as(admin, 'POST', `/api/backups/${kept}/restore`, {});
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.equal(r.json.restored, kept);
  assert.match(r.json.pre_restore, /-pre-restore/);
  assert.match(r.json.recovery_code, /^[0-9A-Z]{5}(-[0-9A-Z]{5}){3}$/);
  assert.notEqual(app.db.prepare("SELECT value FROM settings WHERE key = 'recovery_hash'").get().value, oldHash);

  assert.deepEqual(employees(), ['A1'], 'exactly the backup data, nothing from the WAL');
  assert.equal(app.db.prepare('SELECT COUNT(*) n FROM sites').get().n, 0);
  assert.equal(app.db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
  assert.equal(app.db.prepare('SELECT COUNT(*) n FROM users WHERE id = ?').get(other.id).n, 0, 'the user made after the backup is gone');
  assert.equal((await as(sec, 'GET', '/api/employees')).status, 401, 'old sessions are gone');
  assert.equal((await as(admin, 'GET', '/api/employees')).status, 200, "the caller's own session was kept");
  assert.equal((await as(admin, 'GET', '/api/employees')).json.total, 1);
  // pre-restore backup holds the data from before
  const pre = new DatabaseSync(path.join(bdir(), r.json.pre_restore), { readOnly: true });
  assert.equal(pre.prepare('SELECT COUNT(*) n FROM employees').get().n, 2);
  pre.close();
  // old recovery code fails, the new one works
  const oldCode = h.codes[0];
  const rec = (code) => call(port, 'POST', '/api/recover', { username: 'admin', recovery_code: code, new_password: 'after restore pass' });
  assert.equal((await rec(oldCode)).status, 401);
  assert.equal((await rec(r.json.recovery_code)).status, 200);
  admin = await h.login(port, 'admin', 'after restore pass');
  // the timer was restarted and the holder serves the new handle
  assert.ok(app.timer, 'timer restarted');
  assert.equal((await as(admin, 'POST', '/api/employees', { staff_id: 'C3', name: 'Gamma' })).status, 201);
  assert.deepEqual(employees(), ['A1', 'C3']);
});

test('a caller who is not in the restored data is logged out', async () => {
  const early = (await as(admin, 'POST', '/api/backups')).json.name; // only "admin" exists
  await as(admin, 'POST', '/api/users', { username: 'boss2', full_name: 'Boss Two', role: 'manager', password: 'boss two pass' });
  const b2 = await h.login(port, 'boss2', 'boss two pass');
  const r = await as(b2, 'POST', `/api/backups/${early}/restore`, {});
  assert.equal(r.status, 200);
  assert.equal((await as(b2, 'GET', '/api/employees')).status, 401);
  assert.equal(app.db.prepare('SELECT COUNT(*) n FROM sessions WHERE user_id <> 1').get().n, 0);
});

test('a backup from a newer schema is refused and nothing changes', async () => {
  admin = await h.login(port, 'admin', 'after restore pass');
  const name = 'rostr-2020-01-01_000000.db';
  const f = path.join(bdir(), name);
  fs.copyFileSync(path.join(bdir(), backup.list(app).find(b => b.kind === 'manual').name), f);
  const d = new DatabaseSync(f);
  d.exec('INSERT INTO schema_version (version) VALUES (999)');
  d.close();
  const before = employees();
  const r = await as(admin, 'POST', `/api/backups/${name}/restore`, {});
  assert.equal(r.status, 409);
  assert.equal(r.json.code, 'newer_schema');
  assert.deepEqual(employees(), before);
  fs.writeFileSync(path.join(bdir(), 'rostr-2020-01-02_000000.db'), 'not a database');
  assert.equal((await as(admin, 'POST', '/api/backups/rostr-2020-01-02_000000.db/restore', {})).status, 400);
  assert.deepEqual(employees(), before);
});
