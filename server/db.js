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
`, `
ALTER TABLE lists ADD COLUMN meta TEXT NOT NULL DEFAULT '{}';
ALTER TABLE workers ADD COLUMN replaces_id INTEGER REFERENCES workers(id);
ALTER TABLE workers ADD COLUMN replacement_type TEXT;
ALTER TABLE workers ADD COLUMN no_replacement_needed INTEGER NOT NULL DEFAULT 0;
CREATE INDEX workers_replaces ON workers(replaces_id);
CREATE TABLE holidays (id INTEGER PRIMARY KEY, date TEXT NOT NULL UNIQUE, name TEXT NOT NULL);
CREATE TABLE leaves (
  id INTEGER PRIMARY KEY, worker_id INTEGER NOT NULL REFERENCES workers(id), type TEXT NOT NULL,
  from_date TEXT NOT NULL, to_date TEXT NOT NULL CHECK (to_date >= from_date), reason TEXT,
  status TEXT NOT NULL DEFAULT 'approved' CHECK (status IN ('approved', 'cancelled')),
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
CREATE INDEX leaves_worker ON leaves(worker_id, from_date, to_date);
CREATE TABLE attendance (
  id INTEGER PRIMARY KEY, worker_id INTEGER NOT NULL REFERENCES workers(id), date TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('present', 'absent')), remark TEXT,
  source TEXT NOT NULL CHECK (source IN ('daily_log', 'manual')), created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  UNIQUE (worker_id, date));
CREATE INDEX attendance_date ON attendance(date);
CREATE TABLE requirements (
  id INTEGER PRIMARY KEY, site_id INTEGER NOT NULL REFERENCES sites(id), position TEXT NOT NULL,
  required INTEGER NOT NULL CHECK (required >= 0), notes TEXT, UNIQUE (site_id, position));
CREATE TABLE events (
  id INTEGER PRIMARY KEY, worker_id INTEGER NOT NULL REFERENCES workers(id),
  type TEXT NOT NULL CHECK (type IN ('created', 'status', 'site', 'position', 'shift', 'deleted', 'restored', 'leave_added', 'leave_cancelled')),
  from_value TEXT, to_value TEXT, effective_date TEXT NOT NULL, note TEXT, created_at TEXT NOT NULL);
CREATE INDEX events_worker ON events(worker_id);
INSERT INTO settings (key, value) VALUES ('weekly_off_days', '[]');
INSERT INTO lists (list, value, sort) VALUES
  ('leave_types', 'Annual', 1), ('leave_types', 'Sick', 2), ('leave_types', 'Emergency', 3),
  ('leave_types', 'Unpaid', 4), ('leave_types', 'Other', 5);
`, `
CREATE TABLE users (
  id INTEGER PRIMARY KEY, username TEXT NOT NULL UNIQUE COLLATE NOCASE, full_name TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('manager', 'supervisor', 'viewer')), password_hash TEXT NOT NULL,
  active INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  last_login_at TEXT, password_changed_at TEXT NOT NULL);
CREATE TABLE sessions (
  id_hash TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL, last_seen_at TEXT NOT NULL, expires_at TEXT NOT NULL, user_agent TEXT);
CREATE INDEX sessions_user ON sessions(user_id);
`, `
-- 4: "worker" becomes "employee" everywhere (owner 2026-12-09). Renaming keeps existing data; foreign keys follow the table.
ALTER TABLE workers RENAME TO employees;
ALTER TABLE leaves RENAME COLUMN worker_id TO employee_id;
ALTER TABLE attendance RENAME COLUMN worker_id TO employee_id;
ALTER TABLE events RENAME COLUMN worker_id TO employee_id;
DROP INDEX workers_staff_id_live;
CREATE UNIQUE INDEX employees_staff_id_live ON employees(staff_id) WHERE deleted_at IS NULL;
DROP INDEX workers_site;
CREATE INDEX employees_site ON employees(site_id);
DROP INDEX workers_replaces;
CREATE INDEX employees_replaces ON employees(replaces_id);
DROP INDEX leaves_worker;
CREATE INDEX leaves_employee ON leaves(employee_id, from_date, to_date);
DROP INDEX events_worker;
CREATE INDEX events_employee ON events(employee_id);
UPDATE fields SET entity = 'employee' WHERE entity = 'worker';
`, `
-- 5: saved views on a list screen, one set per user. query = the screen's own JSON state (search, filters, columns).
CREATE TABLE saved_views (
  id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, entity TEXT NOT NULL,
  name TEXT NOT NULL, query TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  UNIQUE (user_id, entity, name));
`, `
-- 6: date fields can warn ahead. remind_days = how many days before the date it shows under Needs attention (null = off).
ALTER TABLE fields ADD COLUMN remind_days INTEGER;
`, `
-- 7: one photo per employee, kept in the database so backups and workspace exports carry it. photo_at changes on every
-- upload, so the page can ask for the new picture (?v=photo_at).
ALTER TABLE employees ADD COLUMN photo_at TEXT;
CREATE TABLE photos (employee_id INTEGER PRIMARY KEY REFERENCES employees(id) ON DELETE CASCADE,
  mime TEXT NOT NULL, data BLOB NOT NULL, updated_at TEXT NOT NULL);
`, `
-- 8: planned changes. A site move or status change set for a later date; it is applied on that date (or the first request
-- after it) through records.update, so it writes the same events as a change made by hand. result: null while planned,
-- 'done', 'cancelled', or 'failed: <reason>'.
CREATE TABLE plans (id INTEGER PRIMARY KEY, employee_id INTEGER NOT NULL REFERENCES employees(id),
  kind TEXT NOT NULL CHECK (kind IN ('site', 'status')), value TEXT NOT NULL, date TEXT NOT NULL, note TEXT,
  created_by INTEGER, created_at TEXT NOT NULL, result TEXT, result_at TEXT);
CREATE INDEX plans_due ON plans (date) WHERE result IS NULL;
`];

// Inside a transaction a nested tx becomes a savepoint, so a failed inner step undoes only itself.
let sp = 0;
function tx(db, fn) {
  const nested = db.isTransaction;
  const name = 'sp' + sp++;
  db.exec(nested ? `SAVEPOINT ${name}` : 'BEGIN');
  try { const r = fn(); db.exec(nested ? `RELEASE ${name}` : 'COMMIT'); return r; } catch (e) {
    db.exec(nested ? `ROLLBACK TO ${name}; RELEASE ${name}` : 'ROLLBACK');
    throw e;
  }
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
    (entity, key, label, type, options, show_filter, builtin, sort, created_at, updated_at) VALUES ('employee', ?, ?, ?, ?, ?, 1, ?, ?, ?)`);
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

module.exports = { open, dataDir, tx, MIGRATIONS };
