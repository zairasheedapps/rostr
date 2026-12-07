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
  assert.equal(db.prepare('SELECT MAX(version) v FROM schema_version').get().v, 3);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM schema_version').get().n, 3);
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
    db.prepare("SELECT key FROM fields WHERE entity = 'worker' AND builtin = 1 ORDER BY sort").all().map(r => r.key),
    ['nationality', 'id_number', 'sponsor', 'mobile', 'email', 'education']);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM fields').get().n, 6);
  assert.deepEqual(lists.listStatuses(db).map(s => [s.value, s.group]), [
    ['active', 'working'], ['inactive', 'inactive'], ['resigned', 'offboarded'], ['offboarded', 'offboarded']]);
  assert.deepEqual(JSON.parse(db.prepare("SELECT options FROM fields WHERE key = 'education'").get().options),
    ['None', 'School', 'Diploma', 'Bachelor', 'Master', 'Other']);
  db.close();
});

test('migrations 2 and 3 on a phase 1 database keeps the data and adds the new parts', () => {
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
    INSERT INTO workers (staff_id, name, status, site_id, position, created_at, updated_at) VALUES ('A1', 'Old Worker', 'on_leave', 1, 'Welder', 'x', 'x');
    INSERT INTO statuses (value, label, "group", sort) VALUES ('on_leave', 'On leave', 'leave', 1);
    INSERT INTO lists (list, value, sort) VALUES ('shifts', 'Day', 1);`);
  old.close();

  const db = open(dir);
  assert.equal(db.prepare('SELECT MAX(version) v FROM schema_version').get().v, 3);
  const w = db.prepare('SELECT * FROM workers').get();
  assert.deepEqual([w.staff_id, w.status, w.site_id, w.position, w.replaces_id, w.no_replacement_needed], ['A1', 'on_leave', 1, 'Welder', null, 0]);
  assert.equal(db.prepare("SELECT meta FROM lists WHERE value = 'Day'").get().meta, '{}');
  assert.deepEqual(db.prepare("SELECT value FROM lists WHERE list = 'leave_types' ORDER BY sort").all().map(r => r.value), ['Annual', 'Sick', 'Emergency', 'Unpaid', 'Other']);
  assert.equal(db.prepare("SELECT value FROM settings WHERE key = 'weekly_off_days'").get().value, '[]');
  for (const t of ['holidays', 'leaves', 'attendance', 'requirements', 'events']) assert.equal(db.prepare(`SELECT COUNT(*) n FROM ${t}`).get().n, 0);
  db.close();
  const again = open(dir); // reopening runs nothing twice
  assert.equal(again.prepare("SELECT COUNT(*) n FROM lists WHERE list = 'leave_types'").get().n, 5);
  assert.equal(again.prepare('SELECT COUNT(*) n FROM schema_version').get().n, 3);
  again.close();
});

test('new databases: no on_leave status, no leave group, leave types seeded once', () => {
  const db = h.newDb();
  assert.equal(db.prepare("SELECT COUNT(*) n FROM statuses WHERE value = 'on_leave' OR \"group\" = 'leave'").get().n, 0);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM lists WHERE list = 'leave_types'").get().n, 5);
  db.close();
});
