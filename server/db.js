'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { SEED_STATUSES, SEED_FIELDS } = require('./entities');

const dataDir = () => process.env.ROSTR_DATA || path.join(process.env.LOCALAPPDATA || os.homedir(), 'Rostr');

// Append only. Index + 1 is the schema version.
const MIGRATIONS = [`
CREATE TABLE sites (
  id INTEGER PRIMARY KEY, name TEXT NOT NULL, active INTEGER NOT NULL DEFAULT 1,
  custom TEXT NOT NULL DEFAULT '{}', created_at TEXT NOT NULL, updated_at TEXT NOT NULL, deleted_at TEXT);
CREATE UNIQUE INDEX sites_name_live ON sites(name) WHERE deleted_at IS NULL;
CREATE TABLE workers (
  id INTEGER PRIMARY KEY, staff_id TEXT NOT NULL, name TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'active',
  site_id INTEGER REFERENCES sites(id) ON DELETE RESTRICT,
  position TEXT, shift TEXT, vendor TEXT, joining_date TEXT, last_working_date TEXT,
  custom TEXT NOT NULL DEFAULT '{}', created_at TEXT NOT NULL, updated_at TEXT NOT NULL, deleted_at TEXT);
CREATE UNIQUE INDEX workers_staff_id_live ON workers(staff_id) WHERE deleted_at IS NULL;
CREATE INDEX workers_site ON workers(site_id);
CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT);
CREATE TABLE statuses (
  id INTEGER PRIMARY KEY, value TEXT NOT NULL UNIQUE, label TEXT NOT NULL, "group" TEXT NOT NULL,
  color TEXT, sort INTEGER NOT NULL, archived_at TEXT);
CREATE TABLE lists (
  id INTEGER PRIMARY KEY, list TEXT NOT NULL, value TEXT NOT NULL, sort INTEGER NOT NULL, archived_at TEXT,
  UNIQUE (list, value));
CREATE TABLE fields (
  id INTEGER PRIMARY KEY, entity TEXT NOT NULL, key TEXT NOT NULL, label TEXT NOT NULL, type TEXT NOT NULL,
  options TEXT, required INTEGER NOT NULL DEFAULT 0, section TEXT NOT NULL DEFAULT 'Details', sort INTEGER NOT NULL,
  show_list INTEGER NOT NULL DEFAULT 0, show_filter INTEGER NOT NULL DEFAULT 0, show_export INTEGER NOT NULL DEFAULT 1,
  builtin INTEGER NOT NULL DEFAULT 0, archived_at TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  UNIQUE (entity, key));
`];

function tx(db, fn) {
  db.exec('BEGIN');
  try { const r = fn(); db.exec('COMMIT'); return r; } catch (e) { db.exec('ROLLBACK'); throw e; }
}

function migrate(db) {
  db.exec('CREATE TABLE IF NOT EXISTS schema_version (version INTEGER NOT NULL)');
  let v = db.prepare('SELECT MAX(version) AS v FROM schema_version').get().v || 0;
  for (; v < MIGRATIONS.length; v++) {
    tx(db, () => { db.exec(MIGRATIONS[v]); db.prepare('INSERT INTO schema_version (version) VALUES (?)').run(v + 1); });
  }
}

// INSERT OR IGNORE on the unique keys makes this safe to run on every start.
function seed(db) {
  const now = new Date().toISOString();
  const st = db.prepare('INSERT OR IGNORE INTO statuses (value, label, "group", sort) VALUES (?, ?, ?, ?)');
  SEED_STATUSES.forEach(([value, label, group], i) => st.run(value, label, group, i + 1));
  const fl = db.prepare(`INSERT OR IGNORE INTO fields
    (entity, key, label, type, options, show_filter, builtin, sort, created_at, updated_at) VALUES ('worker', ?, ?, ?, ?, ?, 1, ?, ?, ?)`);
  SEED_FIELDS.forEach(([key, label, type, filter, options], i) =>
    fl.run(key, label, type, options ? JSON.stringify(options) : null, filter, i + 1, now, now));
}

function open(dir = dataDir()) {
  fs.mkdirSync(dir, { recursive: true });
  const db = new DatabaseSync(path.join(dir, 'rostr.db'));
  db.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000; PRAGMA foreign_keys = ON;');
  migrate(db);
  seed(db);
  return db;
}

module.exports = { open, dataDir, tx };
