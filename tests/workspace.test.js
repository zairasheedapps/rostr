'use strict';
const h = require('./helpers');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');
const ExcelJS = require('exceljs');
const JSZip = require('exceljs/node_modules/jszip');
const { start } = require('../server/main');
const limiter = require('../server/ratelimit');
const { call, ADMIN } = h;

let srv, app, port, admin, dir;
before(async () => {
  dir = h.newDir();
  ({ server: srv, app, port } = await start({ port: 0, dir }));
  await h.setup(port, { lock: true, company_name: 'Acme Ltd' });
  admin = await h.login(port);
});
after(() => { srv.closeAllConnections(); srv.close(); app.close(); h.cleanup(); });
beforeEach(() => limiter.reset());
const as = (hd, m, u, b) => call(port, m, u, b, hd);

test('export: a zip with the database, employees.xlsx and README.txt; no sessions, no recovery hash', async () => {
  await as(admin, 'POST', '/api/employees', { staff_id: 'E1', name: 'Exported' });
  assert.equal(app.db.prepare('SELECT COUNT(*) n FROM sessions').get().n, 1, 'there is a live session to strip');
  assert.equal((await h.raw(port, '/api/workspace/export')).status, 401);
  const r = await h.raw(port, '/api/workspace/export', admin);
  assert.equal(r.status, 200);
  assert.equal(r.headers['content-type'], 'application/zip');
  assert.match(r.headers['content-disposition'], /^attachment; filename="rostr-export-\d{4}-\d{2}-\d{2}\.zip"$/);
  const z = await JSZip.loadAsync(r.body); // opened by a different zip reader than ours
  assert.deepEqual(Object.keys(z.files).sort(), ['README.txt', 'employees.xlsx', 'rostr.db']);
  assert.match(await z.file('README.txt').async('string'), /Rostr/);
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(await z.file('employees.xlsx').async('nodebuffer'));
  assert.ok(JSON.stringify(wb.getWorksheet('Employees').getRow(2).values).includes('Exported'));
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rostr-exp-check-'));
  try {
    const f = path.join(tmp, 'x.db');
    fs.writeFileSync(f, await z.file('rostr.db').async('nodebuffer'));
    const d = new DatabaseSync(f);
    assert.equal(d.prepare('SELECT COUNT(*) n FROM sessions').get().n, 0);
    assert.equal(d.prepare("SELECT COUNT(*) n FROM settings WHERE key = 'recovery_hash'").get().n, 0);
    assert.equal(d.prepare('SELECT COUNT(*) n FROM employees').get().n, 1);
    d.close();
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
  assert.equal(app.db.prepare('SELECT COUNT(*) n FROM sessions').get().n, 1, 'the live data was not touched');
  assert.equal(app.db.prepare("SELECT COUNT(*) n FROM settings WHERE key = 'recovery_hash'").get().n, 1);
  assert.deepEqual(fs.readdirSync(os.tmpdir()).filter(n => n.startsWith('rostr-export-')), [], 'temp folder removed');
});

test('delete is refused without the right password and company name, and for non-managers', async () => {
  await as(admin, 'POST', '/api/users', { username: 'sup', full_name: 'Sup', role: 'supervisor', password: 'supervisor pass' });
  const sup = await h.login(port, 'sup', 'supervisor pass');
  const del = (hd, b) => as(hd, 'POST', '/api/workspace/delete', b);
  assert.equal((await del(sup, { password: 'supervisor pass', company_name: 'Acme Ltd' })).status, 403);
  assert.equal((await del(admin, { password: ADMIN.password, company_name: 'acme ltd' })).status, 400, 'case must match');
  assert.equal((await del(admin, { password: ADMIN.password })).status, 400);
  assert.equal((await del(admin, { password: 'wrong password', company_name: 'Acme Ltd' })).status, 403);
  assert.equal((await del(admin, { company_name: 'Acme Ltd' })).status, 403);
  assert.equal((await as(admin, 'GET', '/api/employees')).json.total, 1, 'nothing happened');
  assert.deepEqual(fs.readdirSync(path.dirname(dir)).filter(n => n.startsWith('Rostr-deleted')), []);
});

test('local delete moves the folder and the next request gets setup_required, no restart', async () => {
  const r = await as(admin, 'POST', '/api/workspace/delete', { password: ADMIN.password, company_name: 'Acme Ltd' });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.match(r.json.moved_to, /^Rostr-deleted-\d{8}-\d{6}/);
  const moved = path.join(path.dirname(dir), r.json.moved_to);
  try {
    assert.ok(fs.existsSync(path.join(moved, 'rostr.db')), 'the old data is in the moved folder: the undo');
    assert.ok(fs.existsSync(path.join(moved, 'backups')));
    const old = new DatabaseSync(path.join(moved, 'rostr.db'), { readOnly: true });
    assert.equal(old.prepare('SELECT COUNT(*) n FROM employees').get().n, 1);
    old.close();
    const next = await call(port, 'GET', '/api/employees');
    assert.equal(next.status, 409);
    assert.equal(next.json.code, 'setup_required');
    assert.equal((await call(port, 'GET', '/api/setup')).json.needs_setup, true);
    assert.equal((await as(admin, 'GET', '/api/employees')).status, 409);
    const again = await h.setup(port, { lock: true, company_name: 'Fresh Co' });
    assert.ok(again.recovery_code);
    const hd = await h.login(port);
    assert.equal((await as(hd, 'GET', '/api/employees')).json.total, 0, 'a fresh empty workspace');
    assert.ok(app.timer, 'the backup timer runs again');
  } finally { fs.rmSync(moved, { recursive: true, force: true }); }
});
