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
  assert.equal(db.prepare('SELECT MAX(version) v FROM schema_version').get().v, 1);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM schema_version').get().n, 1);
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
    ['active', 'working'], ['on_leave', 'leave'], ['inactive', 'inactive'], ['resigned', 'offboarded'], ['offboarded', 'offboarded']]);
  assert.deepEqual(JSON.parse(db.prepare("SELECT options FROM fields WHERE key = 'education'").get().options),
    ['None', 'School', 'Diploma', 'Bachelor', 'Master', 'Other']);
  db.close();
});
