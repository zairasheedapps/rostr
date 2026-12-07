'use strict';
// Setup, users, passwords, sessions, login and recovery. Route and role wiring is in api.js.
const crypto = require('node:crypto');
const { promisify } = require('node:util');
const { httpError } = require('./validate');
const { tx } = require('./db');
const calendar = require('./calendar');
const limiter = require('./ratelimit');

const scrypt = promisify(crypto.scrypt);
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
const bad = (m, code = 'invalid_value') => httpError(400, code, m);
const now = () => new Date().toISOString();
const DAY = 86400e3;
const COOKIE = 'rostr_session';

// ---- settings ----
const getSetting = (db, k) => db.prepare('SELECT value FROM settings WHERE key = ?').get(k)?.value ?? null;
const setSetting = (db, k, v) => db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(k, v);
const needsSetup = (db) => getSetting(db, 'setup_done_at') === null;
const lockOn = (db, mode) => mode === 'hosted' || getSetting(db, 'lock') !== '0';

// ---- passwords: scrypt$N$r$p$salt_b64$hash_b64 ----
const N = 16384, R = 8, P = 1, KEYLEN = 64;

async function hashPassword(pw) {
  const salt = crypto.randomBytes(16);
  const key = await scrypt(pw, salt, KEYLEN, { N, r: R, p: P });
  return `scrypt$${N}$${R}$${P}$${salt.toString('base64')}$${key.toString('base64')}`;
}

async function verifyPassword(stored, pw) {
  const [alg, n, r, p, salt, hash] = String(stored).split('$');
  if (alg !== 'scrypt' || !hash) return false;
  const want = Buffer.from(hash, 'base64');
  const got = await scrypt(pw, Buffer.from(salt, 'base64'), want.length, { N: +n, r: +r, p: +p });
  return crypto.timingSafeEqual(got, want);
}

let dummy; // a real hash to check against when the user doesn't exist, so both cases take the same time
const dummyHash = () => (dummy ??= hashPassword(crypto.randomBytes(16).toString('hex')));

function checkPasswordRules(pw, username) {
  if (typeof pw !== 'string' || pw.length < 8 || pw.length > 128) throw bad('password must be 8 to 128 characters', 'invalid_password');
  if (new Set(pw).size === 1) throw bad('password cannot be one repeated character', 'invalid_password');
  if (username && pw.toLowerCase() === username.toLowerCase()) throw bad('password cannot be the username', 'invalid_password');
}

// Checks the caller's own password for a sensitive action; failures count against the same limits as login.
async function confirmPassword(c, pw) {
  const a = limiter.attempt(c.mode, c.ip, `pw|${c.user.id}`);
  const row = c.db.prepare('SELECT password_hash FROM users WHERE id = ?').get(c.user.id);
  if (typeof pw !== 'string' || !(await verifyPassword(row.password_hash, pw))) {
    a.fail();
    throw httpError(403, 'bad_password', 'Password is not correct');
  }
  a.ok();
}

// ---- recovery code: 4 groups of 5 Crockford base32 characters; only its hash is stored ----
const ALPHA = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const normCode = (c) => String(c).toUpperCase().replace(/[^0-9A-Z]/g, '').replace(/[IL]/g, '1').replace(/O/g, '0');

function rotateRecovery(db) {
  let s = '';
  for (const b of crypto.randomBytes(20)) s += ALPHA[b & 31]; // 256 is a multiple of 32: no bias
  const code = s.match(/.{5}/g).join('-');
  setSetting(db, 'recovery_hash', sha(normCode(code)));
  return code;
}

function recoveryMatches(db, code) {
  const stored = getSetting(db, 'recovery_hash');
  if (!stored || typeof code !== 'string') return false;
  return crypto.timingSafeEqual(Buffer.from(sha(normCode(code))), Buffer.from(stored));
}

// ---- users ----
const COLS = 'id, username, full_name, role, active, created_at, updated_at, last_login_at, password_changed_at';
const ROLES = ['manager', 'supervisor', 'viewer'];
const shape = (r) => r && { ...r, active: !!r.active };

function cleanUsername(v) {
  const u = typeof v === 'string' ? v.trim().toLowerCase() : '';
  if (!/^[a-z0-9._-]{3,40}$/.test(u)) throw bad('username must be 3 to 40 characters: letters, digits, dot, dash or underscore');
  return u;
}
function cleanFullName(v) {
  if (typeof v !== 'string' || !v.trim() || v.trim().length > 100) throw bad('full_name must be text, 1 to 100 characters');
  return v.trim();
}
function cleanRole(v) {
  if (!ROLES.includes(v)) throw bad('role must be manager, supervisor or viewer');
  return v;
}

function getUser(db, id) {
  const r = /^\d+$/.test(String(id)) && db.prepare(`SELECT ${COLS} FROM users WHERE id = ?`).get(Number(id));
  if (!r) throw httpError(404, 'not_found', 'User not found');
  return r;
}

const listUsers = (db) => db.prepare(`SELECT ${COLS} FROM users ORDER BY id`).all().map(shape);

async function createUser(db, b) {
  const username = cleanUsername(b.username), full_name = cleanFullName(b.full_name), role = cleanRole(b.role);
  checkPasswordRules(b.password, username);
  const hash = await hashPassword(b.password);
  const t = now();
  try {
    const r = db.prepare('INSERT INTO users (username, full_name, role, password_hash, created_at, updated_at, password_changed_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(username, full_name, role, hash, t, t, t);
    return shape(getUser(db, r.lastInsertRowid));
  } catch (e) {
    if (/UNIQUE constraint/.test(e.message)) throw httpError(409, 'duplicate', 'That username is taken');
    throw e;
  }
}

function updateUser(db, id, b) {
  return tx(db, () => {
    const row = getUser(db, id);
    const full_name = b.full_name === undefined ? row.full_name : cleanFullName(b.full_name);
    const role = b.role === undefined ? row.role : cleanRole(b.role);
    if (b.active !== undefined && typeof b.active !== 'boolean') throw bad('active must be true or false');
    const active = b.active === undefined ? !!row.active : b.active;
    if (row.role === 'manager' && row.active && (role !== 'manager' || !active)) {
      const others = db.prepare("SELECT COUNT(*) AS n FROM users WHERE role = 'manager' AND active = 1 AND id <> ?").get(row.id).n;
      if (!others) throw httpError(409, 'last_manager', 'There must be at least one active manager');
    }
    db.prepare('UPDATE users SET full_name = ?, role = ?, active = ?, updated_at = ? WHERE id = ?').run(full_name, role, +active, now(), row.id);
    if (!active) db.prepare('DELETE FROM sessions WHERE user_id = ?').run(row.id);
    return shape(getUser(db, row.id));
  });
}

// A manager sets anyone else's password. A user changes their own and must give current_password.
async function setPassword(c) {
  const target = getUser(c.db, c.p.id);
  const self = target.id === c.user.id;
  if (self) await confirmPassword(c, c.body.current_password);
  else if (c.user.role !== 'manager') throw httpError(403, 'forbidden', 'Not allowed for your role');
  checkPasswordRules(c.body.new_password, target.username);
  const hash = await hashPassword(c.body.new_password);
  tx(c.db, () => {
    c.db.prepare('UPDATE users SET password_hash = ?, password_changed_at = ?, updated_at = ? WHERE id = ?').run(hash, now(), now(), target.id);
    c.db.prepare('DELETE FROM sessions WHERE user_id = ? AND id_hash <> ?').run(target.id, self && c.session ? c.session : '');
  });
  return [200, { ok: true }];
}

// ---- sessions ----
const cookieHeader = (token, mode, maxAge = 30 * DAY / 1000) =>
  `${COOKIE}=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${maxAge}${mode === 'hosted' ? '; Secure' : ''}`;

function readCookie(req) {
  for (const part of (req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === COOKIE) return part.slice(i + 1).trim();
  }
  return null;
}

function createSession(db, userId, ua) {
  const token = crypto.randomBytes(32).toString('base64url');
  const t = now();
  db.prepare('INSERT INTO sessions (id_hash, user_id, created_at, last_seen_at, expires_at, user_agent) VALUES (?, ?, ?, ?, ?, ?)')
    .run(sha(token), userId, t, t, new Date(Date.now() + 30 * DAY).toISOString(), String(ua || '').slice(0, 200));
  return token;
}

// Role and active come from the users table on every request. Returns { user, session } or null.
function authenticate(c) {
  const { db } = c;
  if (!lockOn(db, c.mode)) {
    const u = db.prepare(`SELECT ${COLS} FROM users WHERE role = 'manager' AND active = 1 ORDER BY id LIMIT 1`).get();
    return u && { user: shape(u), session: null };
  }
  const token = readCookie(c.req);
  if (!token) return null;
  const id = sha(token);
  const s = db.prepare(`SELECT s.last_seen_at, s.expires_at, ${COLS.split(', ').map(x => 'u.' + x).join(', ')}
    FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.id_hash = ?`).get(id);
  if (!s || s.expires_at <= now() || !s.active) return null;
  if (Date.now() - Date.parse(s.last_seen_at) > DAY) {
    db.prepare('UPDATE sessions SET last_seen_at = ?, expires_at = ? WHERE id_hash = ?').run(now(), new Date(Date.now() + 30 * DAY).toISOString(), id);
    c.res.setHeader('Set-Cookie', cookieHeader(token, c.mode));
  }
  const { last_seen_at, expires_at, ...user } = s;
  return { user: shape(user), session: id };
}

// ---- handlers ----
const SETUP_ERR = () => httpError(409, 'already_set_up', 'Setup is already done');

async function setup(c) {
  const a = limiter.attempt(c.mode, c.ip, 'setup|' + c.ip);
  try {
    if (!needsSetup(c.db)) throw SETUP_ERR();
    const b = c.body;
    if (typeof b.company_name !== 'string' || !b.company_name.trim() || b.company_name.trim().length > 100) throw bad('company_name must be text, 1 to 100 characters');
    if (b.lock !== undefined && typeof b.lock !== 'boolean') throw bad('lock must be true or false');
    const lock = c.mode === 'hosted' ? true : b.lock ?? true;
    const ad = b.admin;
    if (ad === null || typeof ad !== 'object' || Array.isArray(ad)) throw bad('admin must be an object');
    const username = cleanUsername(ad.username), full_name = cleanFullName(ad.full_name);
    checkPasswordRules(ad.password, username);
    const hash = await hashPassword(ad.password);
    const out = tx(c.db, () => {
      if (!needsSetup(c.db)) throw SETUP_ERR(); // another setup finished while this one was hashing
      calendar.setCalendar(c.db, { weekly_off_days: b.weekly_off_days }); // validates
      setSetting(c.db, 'company_name', b.company_name.trim());
      setSetting(c.db, 'lock', lock ? '1' : '0');
      const t = now();
      c.db.prepare("INSERT INTO users (username, full_name, role, password_hash, created_at, updated_at, password_changed_at) VALUES (?, ?, 'manager', ?, ?, ?, ?)")
        .run(username, full_name, hash, t, t, t);
      setSetting(c.db, 'setup_done_at', t);
      return { recovery_code: rotateRecovery(c.db), lock };
    });
    return [201, out];
  } catch (e) { if (e.code === 'already_set_up') a.fail(); throw e; } // only probing a finished setup counts: typos in the wizard must not lock it
}

async function login(c) {
  const { username, password } = c.body;
  if (typeof username !== 'string' || typeof password !== 'string') throw bad('username and password are needed');
  const name = username.trim().toLowerCase();
  const a = limiter.attempt(c.mode, c.ip, `login|${c.ip}|${name}`);
  const row = c.db.prepare('SELECT * FROM users WHERE username = ?').get(name);
  const good = await verifyPassword(row ? row.password_hash : await dummyHash(), password);
  if (!row || !good || !row.active) { a.fail(); throw httpError(401, 'bad_login', 'Wrong username or password'); }
  a.ok();
  c.db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(now());
  c.db.prepare('UPDATE users SET last_login_at = ? WHERE id = ?').run(now(), row.id);
  c.res.setHeader('Set-Cookie', cookieHeader(createSession(c.db, row.id, c.req.headers['user-agent']), c.mode));
  return [200, { user: shape(getUser(c.db, row.id)) }];
}

function logout(c) {
  if (c.session) c.db.prepare('DELETE FROM sessions WHERE id_hash = ?').run(c.session);
  else { const t = readCookie(c.req); if (t) c.db.prepare('DELETE FROM sessions WHERE id_hash = ?').run(sha(t)); }
  c.res.setHeader('Set-Cookie', cookieHeader('', c.mode, 0));
  return [200, { ok: true }];
}

const me = (c) => [200, { user: c.user ?? null, company_name: getSetting(c.db, 'company_name'), mode: c.mode, lock: lockOn(c.db, c.mode) }];

async function recover(c) {
  const { username, recovery_code, new_password } = c.body;
  const a = limiter.attempt(c.mode, c.ip, 'recover|' + c.ip);
  const user = typeof username === 'string' && c.db.prepare("SELECT * FROM users WHERE username = ? AND role = 'manager' AND active = 1").get(username.trim().toLowerCase());
  if (!recoveryMatches(c.db, recovery_code) || !user) { a.fail(); throw httpError(401, 'bad_recovery', 'Username or recovery code is not correct'); }
  checkPasswordRules(new_password, user.username);
  const hash = await hashPassword(new_password);
  const code = tx(c.db, () => {
    if (!recoveryMatches(c.db, recovery_code)) throw httpError(401, 'bad_recovery', 'Username or recovery code is not correct'); // used by a parallel request
    c.db.prepare('UPDATE users SET password_hash = ?, password_changed_at = ?, updated_at = ? WHERE id = ?').run(hash, now(), now(), user.id);
    c.db.prepare('DELETE FROM sessions WHERE user_id = ?').run(user.id);
    return rotateRecovery(c.db);
  });
  a.ok();
  return [200, { recovery_code: code }];
}

async function setLock(c) {
  if (c.mode !== 'local') throw httpError(403, 'forbidden', 'The lock cannot be changed in hosted mode');
  if (typeof c.body.lock !== 'boolean') throw bad('lock must be true or false');
  await confirmPassword(c, c.body.password); // both ways: turning the lock off is the riskier change
  setSetting(c.db, 'lock', c.body.lock ? '1' : '0');
  return [200, { lock: c.body.lock }];
}

module.exports = {
  getSetting, setSetting, needsSetup, lockOn, rotateRecovery, confirmPassword, authenticate, createSession,
  hashPassword, verifyPassword, listUsers, createUser, updateUser, setPassword, setup, login, logout, me, recover, setLock,
};
