'use strict';
const h = require('./helpers');
const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const { start } = require('../server/main');
const limiter = require('../server/ratelimit');
const { call, ADMIN } = h;

const servers = [];
async function boot(opts = {}) {
  const s = await start({ port: 0, dir: h.newDir(), ...opts });
  servers.push(s);
  return s;
}
after(() => { for (const s of servers) { s.server.closeAllConnections(); s.server.close(); s.app.close(); } h.cleanup(); });
beforeEach(() => limiter.reset());

const CODE_RE = /^[0-9A-HJKMNP-TV-Z]{5}(-[0-9A-HJKMNP-TV-Z]{5}){3}$/;
let S, port, admin, codes = {};
const as = (headers, m, u, b) => call(port, m, u, b, headers);

test('setup: 409 setup_required before, once only, recovery code shape', async () => {
  S = await boot(); port = S.port;
  assert.deepEqual((await call(port, 'GET', '/api/setup')).json, { needs_setup: true, mode: 'local' });
  for (const [m, u] of [['GET', '/api/employees'], ['GET', '/api/me'], ['POST', '/api/login']]) {
    const r = await call(port, m, u, m === 'POST' ? {} : undefined);
    assert.equal(r.status, 409, u); assert.equal(r.json.code, 'setup_required');
  }
  const good = { company_name: 'Acme', weekly_off_days: [5], admin: ADMIN, lock: true };
  assert.equal((await call(port, 'POST', '/api/setup', { ...good, company_name: '' })).status, 400);
  assert.equal((await call(port, 'POST', '/api/setup', { ...good, weekly_off_days: [9] })).status, 400);
  assert.equal((await call(port, 'POST', '/api/setup', { ...good, admin: { ...ADMIN, password: 'short' } })).status, 400);
  assert.equal((await call(port, 'POST', '/api/setup', { ...good, admin: { ...ADMIN, password: ADMIN.username } })).status, 400);
  assert.equal((await call(port, 'POST', '/api/setup', { ...good, admin: { ...ADMIN, password: 'aaaaaaaaaa' } })).status, 400);
  assert.equal((await call(port, 'POST', '/api/setup', { ...good, admin: { ...ADMIN, username: 'A b' } })).status, 400);
  const r = await call(port, 'POST', '/api/setup', good);
  assert.equal(r.status, 201);
  assert.match(r.json.recovery_code, CODE_RE);
  codes.first = r.json.recovery_code;
  assert.equal((await call(port, 'POST', '/api/setup', good)).status, 409);
  assert.equal((await call(port, 'GET', '/api/setup')).json.needs_setup, false);
  const db = S.app.db;
  const get = (k) => db.prepare('SELECT value FROM settings WHERE key = ?').get(k)?.value;
  assert.equal(get('company_name'), 'Acme');
  assert.equal(get('lock'), '1');
  assert.ok(get('setup_done_at'));
  assert.equal(get('weekly_off_days'), '[5]');
  assert.notEqual(get('recovery_hash'), codes.first.replace(/-/g, '')); // only a hash is stored
  assert.ok(!JSON.stringify(db.prepare('SELECT * FROM settings').all()).includes(codes.first));
});

test('passwords are scrypt: stored format, 64-byte key, random salt', () => {
  const rows = S.app.db.prepare('SELECT password_hash FROM users').all();
  const m = /^scrypt\$16384\$8\$1\$([A-Za-z0-9+/]+=*)\$([A-Za-z0-9+/]+=*)$/.exec(rows[0].password_hash);
  assert.ok(m, rows[0].password_hash);
  assert.equal(Buffer.from(m[1], 'base64').length, 16);
  assert.equal(Buffer.from(m[2], 'base64').length, 64);
});

test('login: same 401 for a bad user and a bad password; cookie flags; lock blocks every route', async () => {
  const a = await call(port, 'POST', '/api/login', { username: 'nobody', password: 'whatever pass' });
  const b = await call(port, 'POST', '/api/login', { username: ADMIN.username, password: 'wrong password' });
  assert.equal(a.status, 401);
  assert.deepEqual(a.json, b.json);
  assert.equal(a.json.code, 'bad_login');
  for (const [m, u] of [['GET', '/api/employees'], ['GET', '/api/schema/employee'], ['POST', '/api/employees'], ['GET', '/api/export/employees'],
    ['GET', '/api/users'], ['GET', '/api/backups'], ['GET', '/api/workspace/export'], ['GET', '/api/dashboard']]) {
    const r = await call(port, m, u, m === 'POST' ? {} : undefined);
    assert.equal(r.status, 401, `${m} ${u}`);
  }
  const me = await call(port, 'GET', '/api/me');
  assert.deepEqual(me.json, { user: null, company_name: 'Acme', mode: 'local', lock: true });
  const r = await call(port, 'POST', '/api/login', { username: 'ADMIN', password: ADMIN.password }); // case-insensitive
  assert.equal(r.status, 200);
  assert.equal(r.json.user.username, 'admin');
  assert.ok(!('password_hash' in r.json.user));
  const cookie = r.headers['set-cookie'][0];
  assert.match(cookie, /^rostr_session=[A-Za-z0-9_-]{43};/);
  for (const part of ['HttpOnly', 'SameSite=Strict', 'Path=/', 'Max-Age=2592000']) assert.ok(cookie.includes(part), part);
  assert.ok(!cookie.includes('Secure'));
  admin = { cookie: cookie.split(';')[0] };
  assert.equal((await as(admin, 'GET', '/api/employees')).status, 200);
  assert.equal((await as(admin, 'GET', '/api/me')).json.user.role, 'manager');
  const row = S.app.db.prepare('SELECT * FROM sessions').get();
  assert.equal(row.id_hash.length, 64);
  assert.ok(!cookie.includes(row.id_hash));
});

test('session slides after a day, an expired one is refused, logout works', async () => {
  const db = S.app.db;
  const row = () => db.prepare('SELECT * FROM sessions').get();
  const before = row();
  await as(admin, 'GET', '/api/employees');
  assert.equal(row().expires_at, before.expires_at, 'not moved within a day');
  const old = new Date(Date.now() - 2 * 86400e3).toISOString();
  db.prepare('UPDATE sessions SET last_seen_at = ?, expires_at = ?').run(old, new Date(Date.now() + 5 * 86400e3).toISOString());
  const r = await as(admin, 'GET', '/api/employees');
  assert.equal(r.status, 200);
  assert.ok(Date.parse(row().expires_at) > Date.now() + 29 * 86400e3, 'moved to 30 days');
  assert.match(r.headers['set-cookie'][0], /Max-Age=2592000/);
  db.prepare('UPDATE sessions SET expires_at = ?').run(new Date(Date.now() - 1000).toISOString());
  assert.equal((await as(admin, 'GET', '/api/employees')).status, 401);
  admin = await h.login(port);
  const lo = await as(admin, 'POST', '/api/logout');
  assert.equal(lo.status, 200);
  assert.match(lo.headers['set-cookie'][0], /Max-Age=0/);
  assert.equal((await as(admin, 'GET', '/api/employees')).status, 401);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM sessions').get().n, 0);
  admin = await h.login(port);
});

test('rate limit: the 6th attempt is 429, a success clears the count, no route resets it', async () => {
  const bad = () => call(port, 'POST', '/api/login', { username: ADMIN.username, password: 'wrong password' });
  for (let i = 0; i < 5; i++) assert.equal((await bad()).status, 401);
  const r = await bad();
  assert.equal(r.status, 429);
  assert.equal(r.json.code, 'too_many_attempts');
  assert.ok(r.json.retry_after > 800 && r.json.retry_after <= 900);
  assert.equal((await call(port, 'POST', '/api/login', { username: ADMIN.username, password: ADMIN.password })).status, 429, 'locked even with the right password');
  assert.equal((await call(port, 'POST', '/api/login', { username: 'other', password: 'wrong password' })).status, 401, 'other keys are not locked');
  assert.equal((await as(admin, 'POST', '/api/reset-limits')).status, 404, 'there is no route that resets the counters');
  limiter.reset();
  for (let i = 0; i < 4; i++) await bad();
  assert.equal((await call(port, 'POST', '/api/login', { username: ADMIN.username, password: ADMIN.password })).status, 200);
  for (let i = 0; i < 4; i++) assert.equal((await bad()).status, 401);
  assert.equal((await bad()).status, 401, 'the count restarted at the success');
  assert.equal((await bad()).status, 429);
});

test('roles: one allowed and one refused route per permission row', async () => {
  const mk = async (username, role) => {
    const r = await as(admin, 'POST', '/api/users', { username, full_name: username, role, password: 'pass-' + username });
    assert.equal(r.status, 201, JSON.stringify(r.json));
    return { id: r.json.id, ...(await h.login(port, username, 'pass-' + username)) };
  };
  const sup = await mk('sup', 'supervisor'), view = await mk('view', 'viewer');
  const code = async (who, m, u, b) => (await as(who, m, u, b)).status;
  // row 1: read everything except users and backups
  for (const who of [admin, sup, view]) assert.equal(await code(who, 'GET', '/api/employees'), 200);
  assert.equal(await code(view, 'GET', '/api/users'), 403);
  assert.equal(await code(sup, 'GET', '/api/backups'), 403);
  // row 2: employees, leave, daily log, attendance: write
  assert.equal(await code(sup, 'POST', '/api/employees', { staff_id: 'S1', name: 'One' }), 201);
  assert.equal(await code(view, 'POST', '/api/employees', { staff_id: 'S2', name: 'Two' }), 403);
  assert.equal(await code(view, 'POST', '/api/daily-log', {}), 403);
  assert.notEqual(await code(sup, 'POST', '/api/daily-log/match', {}), 403);
  assert.equal(await code(view, 'POST', '/api/leaves', {}), 403);
  assert.equal(await code(view, 'DELETE', '/api/attendance/1/2026-01-01'), 403);
  // row 3: import write, exports for everyone
  assert.equal((await h.raw(port, '/api/export/employees', view)).status, 200);
  assert.equal(await code(view, 'POST', '/api/import/employees/preview', { file: 'x' }), 403);
  assert.equal(await code(sup, 'POST', '/api/import/employees/preview', { file: 'x' }), 400);
  // row 4: fields, lists, statuses, sites, requirements, calendar, settings: manager only
  assert.equal(await code(sup, 'POST', '/api/fields/employee', { label: 'Age', type: 'number' }), 403);
  assert.equal(await code(admin, 'POST', '/api/fields/employee', { label: 'Age', type: 'number' }), 201);
  assert.equal(await code(sup, 'POST', '/api/sites', { name: 'Alpha' }), 403);
  assert.equal(await code(admin, 'POST', '/api/sites', { name: 'Alpha' }), 201);
  assert.equal(await code(sup, 'POST', '/api/lists/positions', { value: 'Welder' }), 403);
  assert.equal(await code(sup, 'POST', '/api/statuses', { label: 'X', group: 'working' }), 403);
  assert.equal(await code(sup, 'PUT', '/api/settings/calendar', { weekly_off_days: [] }), 403);
  assert.equal(await code(sup, 'POST', '/api/requirements', {}), 403);
  assert.equal(await code(sup, 'POST', '/api/holidays', {}), 403);
  assert.equal(await code(sup, 'DELETE', '/api/sites/1'), 403);
  // row 5: users, backups, recovery, workspace
  assert.equal(await code(admin, 'GET', '/api/users'), 200);
  assert.equal(await code(admin, 'GET', '/api/backups'), 200);
  assert.equal(await code(sup, 'GET', '/api/workspace/export'), 403);
  assert.equal(await code(sup, 'POST', '/api/workspace/delete', {}), 403);
  assert.equal(await code(sup, 'PATCH', `/api/users/${view.id}`, { role: 'manager' }), 403);
  assert.equal(await code(sup, 'PUT', '/api/settings/lock', { lock: false }), 403);

  // fresh checks: a role change and a deactivation take effect at once
  assert.equal((await as(admin, 'PATCH', `/api/users/${sup.id}`, { role: 'viewer' })).status, 200);
  assert.equal(await code(sup, 'POST', '/api/employees', { staff_id: 'S3', name: 'Three' }), 403);
  assert.equal((await as(admin, 'PATCH', `/api/users/${view.id}`, { active: false })).status, 200);
  assert.equal(await code(view, 'GET', '/api/employees'), 401);
  assert.equal(S.app.db.prepare('SELECT COUNT(*) n FROM sessions WHERE user_id = ?').get(view.id).n, 0);
  const login = await call(port, 'POST', '/api/login', { username: 'view', password: 'pass-view' });
  assert.equal(login.status, 401, 'a deactivated user cannot log in');
  assert.equal((await as(admin, 'PATCH', `/api/users/${view.id}`, { active: true })).status, 200);

  // the last active manager cannot be removed
  const me = (await as(admin, 'GET', '/api/me')).json.user;
  for (const body of [{ active: false }, { role: 'supervisor' }]) {
    const r = await as(admin, 'PATCH', `/api/users/${me.id}`, body);
    assert.equal(r.status, 409); assert.equal(r.json.code, 'last_manager');
  }
  const m2 = await as(admin, 'POST', '/api/users', { username: 'boss2', full_name: 'Boss Two', role: 'manager', password: 'pass-boss2' });
  assert.equal((await as(admin, 'PATCH', `/api/users/${me.id}`, { full_name: 'Renamed' })).status, 200);
  assert.equal((await as(admin, 'PATCH', `/api/users/${m2.json.id}`, { active: false })).status, 200);
  assert.equal((await as(admin, 'PATCH', `/api/users/${m2.json.id}`, { active: true })).status, 200);
  assert.equal((await as(admin, 'PATCH', `/api/users/${me.id}`, { role: 'supervisor' })).status, 200, 'allowed once another manager exists');
  assert.equal((await as(admin, 'PATCH', `/api/users/${me.id}`, { role: 'manager' })).status, 403, 'and now they are a supervisor');
  const b2 = await h.login(port, 'boss2', 'pass-boss2');
  assert.equal((await as(b2, 'PATCH', `/api/users/${me.id}`, { role: 'manager' })).status, 200);
  assert.equal((await as(b2, 'POST', '/api/users', { username: 'sup', full_name: 'dup', role: 'viewer', password: 'pass-dup-dup' })).status, 409);
});

test('password change ends the other sessions; a manager sets anyone; rules apply', async () => {
  const a1 = await h.login(port), a2 = await h.login(port);
  const me = (await as(a1, 'GET', '/api/me')).json.user;
  const url = `/api/users/${me.id}/password`;
  assert.equal((await as(a1, 'POST', url, { new_password: 'a brand new pass' })).status, 403, 'needs current_password');
  assert.equal((await as(a1, 'POST', url, { current_password: 'nope nope nope', new_password: 'a brand new pass' })).status, 403);
  assert.equal((await as(a1, 'POST', url, { current_password: ADMIN.password, new_password: 'short' })).status, 400);
  assert.equal((await as(a1, 'POST', url, { current_password: ADMIN.password, new_password: 'a brand new pass' })).status, 200);
  assert.equal((await as(a2, 'GET', '/api/employees')).status, 401, 'the other session ended');
  assert.equal((await as(a1, 'GET', '/api/employees')).status, 200, 'this one stays');
  assert.equal((await call(port, 'POST', '/api/login', { username: 'admin', password: ADMIN.password })).status, 401);
  // a manager sets another user's password and ends their sessions
  const u = (await as(a1, 'GET', '/api/users')).json.find(x => x.username === 'boss2');
  const b2 = await h.login(port, 'boss2', 'pass-boss2');
  assert.equal((await as(a1, 'POST', `/api/users/${u.id}/password`, { new_password: 'boss2 new pass' })).status, 200);
  assert.equal((await as(b2, 'GET', '/api/employees')).status, 401);
  // a non-manager cannot set another user's password
  const sup = await h.login(port, 'sup', 'pass-sup');
  assert.equal((await as(sup, 'POST', `/api/users/${u.id}/password`, { new_password: 'whatever pass' })).status, 403);
  admin = await h.login(port, 'admin', 'a brand new pass');
});

test('recovery code: resets a manager password once, then is replaced', async () => {
  const rec = (code, extra = {}) => call(port, 'POST', '/api/recover', { username: 'admin', recovery_code: code, new_password: 'recovered pass 1', ...extra });
  assert.equal((await rec('AAAAA-AAAAA-AAAAA-AAAAA')).status, 401);
  assert.equal((await rec(codes.first, { username: 'sup' })).status, 401, 'not a manager');
  assert.equal((await rec(codes.first, { new_password: 'short' })).status, 400);
  const lower = codes.first.toLowerCase().replace(/-/g, ' ');
  const r = await rec(lower); // case and separators do not matter
  assert.equal(r.status, 200);
  assert.match(r.json.recovery_code, CODE_RE);
  assert.notEqual(r.json.recovery_code, codes.first);
  assert.equal((await rec(codes.first)).status, 401, 'the old code is used up');
  assert.equal((await as(admin, 'GET', '/api/employees')).status, 401, 'old sessions end');
  assert.equal((await call(port, 'POST', '/api/login', { username: 'admin', password: 'recovered pass 1' })).status, 200);
  codes.second = r.json.recovery_code;
  for (let i = 0; i < 5; i++) await rec('AAAAA-AAAAA-AAAAA-AAAAA');
  assert.equal((await rec(codes.second)).status, 429, 'recover is rate limited by IP');
  admin = await h.login(port, 'admin', 'recovered pass 1');
});

test('headers are on every response', async () => {
  for (const [m, u, b] of [['GET', '/api/employees'], ['GET', '/api/nothing'], ['GET', '/api/setup'], ['POST', '/api/login', { username: 1 }], ['GET', '/api/users']]) {
    const r = await call(port, m, u, b);
    assert.equal(r.headers['x-content-type-options'], 'nosniff', u);
    assert.equal(r.headers['referrer-policy'], 'no-referrer');
    assert.equal(r.headers['x-frame-options'], 'DENY');
    assert.equal(r.headers['cross-origin-opener-policy'], 'same-origin');
    assert.equal(r.headers['cache-control'], 'no-store');
  }
  const ok = await as(admin, 'GET', '/api/employees');
  assert.equal(ok.headers['x-frame-options'], 'DENY');
  const dl = await h.raw(port, '/api/export/employees', admin);
  assert.equal(dl.headers['x-frame-options'], 'DENY');
  assert.equal(dl.headers['cache-control'], 'no-store');
  assert.equal((await call(port, 'POST', '/api/login', '{"a":1}', { 'content-type': 'text/plain' })).status, 400);
  assert.equal((await call(port, 'GET', '/api/employees', undefined, { host: 'evil.test' })).status, 403);
});

test('lock off (local): requests act as the manager; turning it on needs the password', async () => {
  const L = await boot();
  const p = L.port;
  const setup = await h.setup(p); // lock: false
  assert.equal(setup.lock, false);
  assert.equal((await call(p, 'GET', '/api/employees')).status, 200);
  assert.equal((await call(p, 'POST', '/api/sites', { name: 'Alpha' })).status, 201);
  const me = (await call(p, 'GET', '/api/me')).json;
  assert.equal(me.lock, false);
  assert.equal(me.user.role, 'manager');
  assert.equal((await call(p, 'PUT', '/api/settings/lock', { lock: true })).status, 403);
  assert.equal((await call(p, 'PUT', '/api/settings/lock', { lock: true, password: 'wrong password' })).status, 403);
  assert.equal((await call(p, 'GET', '/api/employees')).status, 200);
  assert.equal((await call(p, 'PUT', '/api/settings/lock', { lock: true, password: ADMIN.password })).status, 200);
  assert.equal((await call(p, 'GET', '/api/employees')).status, 401);
  const hdr = await h.login(p);
  assert.equal((await call(p, 'PUT', '/api/settings/lock', { lock: false }, hdr)).status, 403); // turning it off needs the password too
  assert.equal((await call(p, 'PUT', '/api/settings/lock', { lock: false, password: ADMIN.password }, hdr)).status, 200);
  assert.equal((await call(p, 'GET', '/api/employees')).status, 200);
});

test('hosted mode: lock always on, Secure cookie, per-IP failure cap', async () => {
  const H = await boot({ mode: 'hosted' });
  const p = H.port;
  assert.equal((await call(p, 'GET', '/api/setup')).json.mode, 'hosted');
  const s = await call(p, 'POST', '/api/setup', { company_name: 'Hosted Co', weekly_off_days: [], admin: ADMIN, lock: false });
  assert.equal(s.status, 201);
  assert.equal(s.json.lock, true);
  assert.equal((await call(p, 'GET', '/api/employees')).status, 401);
  const r = await call(p, 'POST', '/api/login', { username: ADMIN.username, password: ADMIN.password });
  assert.match(r.headers['set-cookie'][0], /; Secure$/);
  const hdr = { cookie: r.headers['set-cookie'][0].split(';')[0] };
  assert.equal((await call(p, 'PUT', '/api/settings/lock', { lock: false }, hdr)).status, 403);
  let last;
  for (let i = 0; i < 50; i++) last = await call(p, 'POST', '/api/login', { username: 'user' + i, password: 'wrong password' });
  assert.equal(last.status, 401);
  const blocked = await call(p, 'POST', '/api/login', { username: 'user99', password: 'wrong password' });
  assert.equal(blocked.status, 429, 'one password tried across many names is stopped');
});
