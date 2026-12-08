'use strict';
const h = require('./helpers');
const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const { open } = require('../server/db');
const lists = require('../server/lists');
after(h.cleanup);

test('1. migrations run twice; data persists after reopening', () => {
  const dir = h.newDir();
  let db = open(dir);
  db.prepare("INSERT INTO sites (name, created_at, updated_at) VALUES ('HQ', 'x', 'x')").run();
  db.close();
  db = open(dir);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM sites').get().n, 1);
  assert.equal(db.prepare('SELECT MAX(version) v FROM schema_version').get().v, 4);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM schema_version').get().n, 4);
  assert.equal(db.prepare('PRAGMA foreign_keys').get().foreign_keys, 1);
  assert.equal(db.prepare('PRAGMA busy_timeout').get().timeout, 5000);
  assert.equal(db.prepare('PRAGMA journal_mode').get().journal_mode, 'wal');
  db.close();
});

test('12. seed: built-in fields and statuses exist once after two starts', () => {
  const dir = h.newDir();
  open(dir).close();
  const db = open(dir);
  assert.deepEqual(
    db.prepare("SELECT key FROM fields WHERE entity = 'employee' AND builtin = 1 ORDER BY sort").all().map(r => r.key),
    ['nationality', 'id_number', 'sponsor', 'mobile', 'email', 'education']);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM fields').get().n, 6);
  assert.deepEqual(lists.listStatuses(db).map(s => [s.value, s.group]), [
    ['active', 'working'], ['inactive', 'inactive'], ['resigned', 'offboarded'], ['offboarded', 'offboarded']]);
  assert.deepEqual(JSON.parse(db.prepare("SELECT options FROM fields WHERE key = 'education'").get().options),
    ['None', 'School', 'Diploma', 'Bachelor', 'Master', 'Other']);
  db.close();
});

test('migrations 2 to 4 on a phase 1 database keeps the data and adds the new parts', () => {
  const { DatabaseSync } = require('node:sqlite');
  const { MIGRATIONS } = require('../server/db');
  const path = require('node:path');
  const dir = h.newDir();
  require('node:fs').mkdirSync(dir, { recursive: true });
  const old = new DatabaseSync(path.join(dir, 'rostr.db'));
  old.exec('CREATE TABLE schema_version (version INTEGER NOT NULL)');
  old.exec(MIGRATIONS[0]);
  old.exec('INSERT INTO schema_version (version) VALUES (1)');
  old.exec(`INSERT INTO sites (id, name, created_at, updated_at) VALUES (1, 'HQ', 'x', 'x');
    INSERT INTO workers (staff_id, name, status, site_id, position, created_at, updated_at) VALUES ('A1', 'Old Employee', 'on_leave', 1, 'Welder', 'x', 'x');
    INSERT INTO statuses (value, label, "group", sort) VALUES ('on_leave', 'On leave', 'leave', 1);
    INSERT INTO lists (list, value, sort) VALUES ('shifts', 'Day', 1);`);
  old.close();

  const db = open(dir);
  assert.equal(db.prepare('SELECT MAX(version) v FROM schema_version').get().v, 4);
  const w = db.prepare('SELECT * FROM employees').get();
  assert.deepEqual([w.staff_id, w.status, w.site_id, w.position, w.replaces_id, w.no_replacement_needed], ['A1', 'on_leave', 1, 'Welder', null, 0]);
  assert.equal(db.prepare("SELECT meta FROM lists WHERE value = 'Day'").get().meta, '{}');
  assert.deepEqual(db.prepare("SELECT value FROM lists WHERE list = 'leave_types' ORDER BY sort").all().map(r => r.value), ['Annual', 'Sick', 'Emergency', 'Unpaid', 'Other']);
  assert.equal(db.prepare("SELECT value FROM settings WHERE key = 'weekly_off_days'").get().value, '[]');
  for (const t of ['holidays', 'leaves', 'attendance', 'requirements', 'events']) assert.equal(db.prepare(`SELECT COUNT(*) n FROM ${t}`).get().n, 0);
  db.close();
  const again = open(dir); // reopening runs nothing twice
  assert.equal(again.prepare("SELECT COUNT(*) n FROM lists WHERE list = 'leave_types'").get().n, 5);
  assert.equal(again.prepare('SELECT COUNT(*) n FROM schema_version').get().n, 4);
  again.close();
});

test('migration 4 renames workers to employees and keeps every row', () => {
  const { DatabaseSync } = require('node:sqlite');
  const { MIGRATIONS } = require('../server/db');
  const path = require('node:path');
  const dir = h.newDir();
  require('node:fs').mkdirSync(dir, { recursive: true });
  const old = new DatabaseSync(path.join(dir, 'rostr.db'));
  old.exec('PRAGMA foreign_keys = ON; CREATE TABLE schema_version (version INTEGER NOT NULL)');
  for (let i = 0; i < 3; i++) { old.exec(MIGRATIONS[i]); old.exec(`INSERT INTO schema_version (version) VALUES (${i + 1})`); }
  old.exec(`INSERT INTO sites (id, name, created_at, updated_at) VALUES (1, 'HQ', 'x', 'x');
    INSERT INTO workers (id, staff_id, name, site_id, created_at, updated_at) VALUES (7, 'A1', 'Ana', 1, 'x', 'x');
    INSERT INTO workers (id, staff_id, name, site_id, replaces_id, created_at, updated_at) VALUES (8, 'A2', 'Ben', 1, 7, 'x', 'x');
    INSERT INTO leaves (worker_id, type, from_date, to_date, created_at, updated_at) VALUES (7, 'Annual', '2026-01-01', '2026-01-02', 'x', 'x');
    INSERT INTO attendance (worker_id, date, status, source, created_at, updated_at) VALUES (7, '2026-01-03', 'present', 'manual', 'x', 'x');
    INSERT INTO events (worker_id, type, effective_date, created_at) VALUES (7, 'created', '2026-01-01', 'x');
    INSERT INTO fields (entity, key, label, type, sort, builtin, created_at, updated_at) VALUES ('worker', 'mobile', 'Mobile', 'text', 1, 1, 'x', 'x');
    INSERT INTO fields (entity, key, label, type, sort, created_at, updated_at) VALUES ('worker', 'badge', 'Badge', 'text', 9, 'x', 'x');`);
  old.close();

  const db = open(dir);
  assert.equal(db.prepare('SELECT MAX(version) v FROM schema_version').get().v, 4);
  const names = db.prepare("SELECT name FROM sqlite_master WHERE type IN ('table', 'index') AND sql IS NOT NULL").all().map(r => r.name);
  assert.deepEqual(names.filter(n => /worker/i.test(n)), []);
  for (const n of ['employees', 'employees_staff_id_live', 'employees_site', 'employees_replaces', 'leaves_employee', 'events_employee']) assert.ok(names.includes(n), n);
  assert.deepEqual(db.prepare('SELECT id, name, replaces_id FROM employees ORDER BY id').all().map(r => [r.id, r.name, r.replaces_id]), [[7, 'Ana', null], [8, 'Ben', 7]]);
  for (const t of ['leaves', 'attendance', 'events']) assert.equal(db.prepare(`SELECT employee_id FROM ${t}`).get().employee_id, 7, t);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM fields WHERE entity = 'worker'").get().n, 0);
  assert.deepEqual(db.prepare("SELECT key FROM fields WHERE entity = 'employee' ORDER BY key").all().map(r => r.key),
    ['badge', 'education', 'email', 'id_number', 'mobile', 'nationality', 'sponsor']); // seed added the rest, no duplicate mobile
  assert.equal(db.prepare('PRAGMA foreign_key_check').all().length, 0);
  assert.ok(/REFERENCES "?employees"?/.test(db.prepare("SELECT sql FROM sqlite_master WHERE name = 'leaves'").get().sql));
  assert.throws(() => db.prepare("INSERT INTO employees (staff_id, name, created_at, updated_at) VALUES ('A1', 'Dup', 'x', 'x')").run(), /UNIQUE/);
  db.close();
});

test('new databases: no on_leave status, no leave group, leave types seeded once', () => {
  const db = h.newDb();
  assert.equal(db.prepare("SELECT COUNT(*) n FROM statuses WHERE value = 'on_leave' OR \"group\" = 'leave'").get().n, 0);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM lists WHERE list = 'leave_types'").get().n, 5);
  db.close();
});
