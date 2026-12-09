'use strict';
// Backups in <data>/backups. The server builds every path; a request name is only ever matched against NAME_RE
// and looked up in that folder, never joined into a path unchecked.
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { httpError } = require('./validate');
const { MIGRATIONS, tx } = require('./db');
const auth = require('./auth');

// rostr-YYYY-MM-DD_HHmmss[-manual|-pre-restore|-pre-update][-N].db  (no suffix = automatic; -N when the name already exists)
const NAME_RE = /^rostr-(\d{4}-\d{2}-\d{2}_\d{6})(?:-(manual|pre-restore|pre-update))?(?:-(\d+))?\.db$/;
const KEEP = { automatic: 14, 'pre-restore': 5, 'pre-update': 5 };
const MANUAL_CAP = 20;
const DAY = 86400e3;

const dirOf = (app) => path.join(app.dir, 'backups');
const two = (n) => String(n).padStart(2, '0');
function stamp(d = new Date()) {
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}_${two(d.getHours())}${two(d.getMinutes())}${two(d.getSeconds())}`;
}

// Newest first.
function list(app) {
  let names = [];
  try { names = fs.readdirSync(dirOf(app)); } catch { return []; }
  return names.map(name => {
    const m = NAME_RE.exec(name);
    if (!m) return null;
    const st = fs.statSync(path.join(dirOf(app), name));
    return { name, size: st.size, created_at: st.mtime.toISOString(), kind: m[2] ?? 'automatic', order: m[1] + String(m[3] ?? 1).padStart(6, '0') };
  }).filter(Boolean).sort((a, b) => (a.order < b.order ? 1 : a.order > b.order ? -1 : 0));
}
const strip = ({ order, ...b }) => b;
const listPublic = (app) => list(app).map(strip);

function make(app, kind) {
  if (kind === 'manual' && list(app).filter(b => b.kind === 'manual').length >= MANUAL_CAP) {
    throw httpError(409, 'limit_reached', `Limit reached: at most ${MANUAL_CAP} manual backups. Delete old ones from the backups folder.`, { limit: MANUAL_CAP });
  }
  fs.mkdirSync(dirOf(app), { recursive: true });
  const base = `rostr-${stamp()}${kind === 'automatic' ? '' : '-' + kind}`;
  let name = base + '.db';
  for (let n = 2; fs.existsSync(path.join(dirOf(app), name)); n++) name = `${base}-${n}.db`;
  app.getDb().prepare('VACUUM INTO ?').run(path.join(dirOf(app), name));
  for (const [k, keep] of Object.entries(KEEP)) {
    for (const old of list(app).filter(b => b.kind === k).slice(keep)) fs.rmSync(path.join(dirOf(app), old.name), { force: true });
  }
  return name;
}

// At start and every 24 hours: one automatic backup if the last one is more than 20 hours old.
function autoIfDue(app) {
  const last = list(app).find(b => b.kind === 'automatic');
  if (!last || Date.now() - Date.parse(last.created_at) > 20 * 3600e3) make(app, 'automatic');
}

function startTimer(app) {
  stopTimer(app);
  app.timer = setInterval(() => { try { autoIfDue(app); } catch (e) { console.error('automatic backup failed:', e.message); } }, DAY);
  app.timer.unref();
}
function stopTimer(app) { if (app.timer) clearInterval(app.timer); app.timer = null; }

function resolve(app, name) {
  if (typeof name !== 'string' || !NAME_RE.test(name)) throw httpError(400, 'bad_name', 'Not a backup name');
  const file = path.join(dirOf(app), name);
  if (!fs.existsSync(file)) throw httpError(404, 'not_found', 'Backup not found');
  return file;
}

const download = (app, name) => [200, fs.readFileSync(resolve(app, name)), name, 'application/octet-stream'];

function schemaVersionOf(file) {
  let b;
  try {
    b = new DatabaseSync(file, { readOnly: true });
    return b.prepare('SELECT MAX(version) AS v FROM schema_version').get().v || 0;
  } catch { throw httpError(400, 'bad_backup', 'That file is not a usable backup'); } finally { b?.close(); }
}

// c.session: the caller's session id hash (null when the lock is off).
function restore(app, name, caller, session) {
  const file = resolve(app, name);
  if (schemaVersionOf(file) > MIGRATIONS.length) throw httpError(409, 'newer_schema', 'That backup was made by a newer version of Rostr');
  const pre = make(app, 'pre-restore');
  const keep = session && app.getDb().prepare('SELECT * FROM sessions WHERE id_hash = ?').get(session);
  app.replace(() => { // timer stopped and database closed by replace()
    for (const ext of ['-wal', '-shm']) fs.rmSync(path.join(app.dir, 'rostr.db' + ext), { force: true }); // an old WAL must not replay onto the restored file
    fs.copyFileSync(file, path.join(app.dir, 'rostr.db'));
  });
  const db = app.getDb(); // reopened and migrated
  const code = tx(db, () => {
    db.prepare('DELETE FROM sessions').run();
    const u = keep && db.prepare('SELECT id FROM users WHERE id = ? AND username = ? AND active = 1').get(caller.id, caller.username);
    if (u) db.prepare('INSERT INTO sessions (id_hash, user_id, created_at, last_seen_at, expires_at, user_agent) VALUES (?, ?, ?, ?, ?, ?)')
      .run(keep.id_hash, u.id, keep.created_at, keep.last_seen_at, keep.expires_at, keep.user_agent);
    return auth.needsSetup(db) ? null : auth.rotateRecovery(db);
  });
  return [200, { restored: name, pre_restore: pre, recovery_code: code }];
}

module.exports = { NAME_RE, list: listPublic, make, autoIfDue, startTimer, stopTimer, download, restore };
