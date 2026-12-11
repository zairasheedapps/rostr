'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { ENTITIES } = require('./entities');
const fields = require('./fields');
const records = require('./records');
const lists = require('./lists');
const { httpError } = require('./validate');
const events = require('./events');
const working = require('./working');
const calendar = require('./calendar');
const leaves = require('./leaves');
const attendance = require('./attendance');
const manpower = require('./manpower');
const { dashboard } = require('./dashboard');
const exporter = require('./export');
const importer = require('./import');
const plans = require('./plans');
const auth = require('./auth');
const backup = require('./backup');
const workspace = require('./workspace');
const views = require('./views');
const bulk = require('./bulk');
const sample = require('./sample');
const { dayReport } = require('./report');
const photos = require('./photos');
const updates = require('./updates');

const BODY_LIMIT = 1024 * 1024;
const IMPORT_LIMIT = 14 * 1024 * 1024; // a 10 MB xlsx is about 13.4 MB as base64 JSON
const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const WRITES = new Set(['POST', 'PATCH', 'PUT', 'DELETE']);

// Role table: the only place roles are checked. Each route names who may call it.
//   public: no login (setup, login, logout, me, recover)   any: every signed-in user, reads and exports
//   write: manager and supervisor                           manager: manager only
// A role can also be a function of the request, for the generic /api/:entity routes (sites are manager-only, employees are not).
const ALLOWED = { any: ['manager', 'supervisor', 'viewer'], write: ['manager', 'supervisor'], manager: ['manager'] };

const routes = [];
function on(method, pattern, role, fn, limit = BODY_LIMIT) {
  const names = [...pattern.matchAll(/:(\w+)/g)].map(m => m[1]);
  routes.push({ method, names, role, re: new RegExp('^' + pattern.replace(/:\w+/g, '([^/]+)') + '$'), fn, limit });
}

// URL entity: singular (employee) or plural (employees).
function entity(name) {
  for (const n of [name, name.replace(/s$/, '')]) if (Object.hasOwn(ENTITIES, n)) return n;
  throw httpError(404, 'not_found', 'Unknown entity');
}
const flag = (c, name) => c.q.get(name) === '1';
const entityRole = (c) => (c.p.entity.replace(/s$/, '') === 'employee' ? 'write' : 'manager'); // decided before the entity is looked up

on('GET', '/api/setup', 'public', c => [200, { needs_setup: auth.needsSetup(c.db), mode: c.mode }]);
on('POST', '/api/setup', 'public', auth.setup);
on('POST', '/api/login', 'public', auth.login);
on('POST', '/api/logout', 'public', auth.logout);
on('GET', '/api/me', 'public', auth.me);
on('POST', '/api/recover', 'public', auth.recover);
on('PUT', '/api/settings/lock', 'manager', auth.setLock);

on('GET', '/api/users', 'manager', c => [200, auth.listUsers(c.db)]);
on('POST', '/api/users', 'manager', async c => [201, await auth.createUser(c.db, c.body)]);
on('PATCH', '/api/users/:id', 'manager', c => [200, auth.updateUser(c.db, c.p.id, c.body)]);
on('POST', '/api/users/:id/password', 'any', auth.setPassword); // a user for themselves, a manager for anyone; checked inside

on('GET', '/api/backups', 'manager', c => [200, backup.list(c.app)]);
on('POST', '/api/backups', 'manager', c => [201, { name: backup.make(c.app, 'manual') }]);
on('POST', '/api/backups/:name/restore', 'manager', c => backup.restore(c.app, c.p.name, c.user, c.session));
on('GET', '/api/backups/:name/download', 'manager', c => backup.download(c.app, c.p.name));

on('GET', '/api/workspace/export', 'manager', workspace.exportZip);
on('GET', '/api/updates', 'any', c => [200, updates.state(c)]);
on('POST', '/api/updates/check', 'manager', async c => [200, await updates.checkNow(c)]);
on('POST', '/api/updates/dismiss', 'manager', c => [200, updates.dismiss(c)]);
on('PUT', '/api/settings/updates', 'manager', c => [200, updates.saveSettings(c)]);
on('POST', '/api/updates/download', 'manager', c => [202, updates.download(c)]);
on('POST', '/api/updates/cancel', 'manager', c => [200, updates.cancel(c)]);
on('POST', '/api/updates/install', 'manager', c => [200, updates.install(c)]);
on('POST', '/api/workspace/delete', 'manager', workspace.remove);

// Specific routes first: the generic /api/:entity routes at the end would also match them.
on('GET', '/api/schema/:entity', 'any', c => [200, fields.schema(c.db, entity(c.p.entity))]);
on('GET', '/api/fields/:entity', 'any', c => [200, fields.list(c.db, entity(c.p.entity), flag(c, 'includeArchived'))]);
on('POST', '/api/fields/:entity/reorder', 'manager', c => [200, fields.reorder(c.db, entity(c.p.entity), c.body.ids)]);
on('POST', '/api/fields/:entity', 'manager', c => [201, fields.create(c.db, entity(c.p.entity), c.body)]);
on('PATCH', '/api/fields/:entity/:id', 'manager', c => [200, fields.update(c.db, entity(c.p.entity), c.p.id, c.body)]);
on('POST', '/api/fields/:entity/:id/archive', 'manager', c => [200, fields.setArchived(c.db, entity(c.p.entity), c.p.id, true)]);
on('POST', '/api/fields/:entity/:id/restore', 'manager', c => [200, fields.setArchived(c.db, entity(c.p.entity), c.p.id, false)]);

on('GET', '/api/statuses', 'any', c => [200, lists.listStatuses(c.db, flag(c, 'includeArchived'))]);
on('POST', '/api/statuses', 'manager', c => [201, lists.addStatus(c.db, c.body)]);
on('PATCH', '/api/statuses/:id', 'manager', c => [200, lists.updateStatus(c.db, c.p.id, c.body)]);
on('POST', '/api/statuses/:id/archive', 'manager', c => [200, lists.setStatusArchived(c.db, c.p.id, true)]);
on('POST', '/api/statuses/:id/restore', 'manager', c => [200, lists.setStatusArchived(c.db, c.p.id, false)]);

on('GET', '/api/lists/:list', 'any', c => [200, lists.listValues(c.db, c.p.list, flag(c, 'includeArchived'))]);
on('POST', '/api/lists/:list', 'manager', c => [201, lists.addValue(c.db, c.p.list, c.body)]);
on('PATCH', '/api/lists/:list/:id', 'manager', c => [200, lists.renameValue(c.db, c.p.list, c.p.id, c.body)]);
on('POST', '/api/lists/:list/:id/archive', 'manager', c => [200, lists.setValueArchived(c.db, c.p.list, c.p.id, true)]);
on('POST', '/api/lists/:list/:id/restore', 'manager', c => [200, lists.setValueArchived(c.db, c.p.list, c.p.id, false)]);

on('GET', '/api/settings/calendar', 'any', c => [200, calendar.getCalendar(c.db)]);
on('PUT', '/api/settings/calendar', 'manager', c => [200, calendar.setCalendar(c.db, c.body)]);
on('GET', '/api/holidays', 'any', c => [200, calendar.listHolidays(c.db, c.q)]);
on('POST', '/api/holidays', 'manager', c => [201, calendar.addHoliday(c.db, c.body)]);
on('DELETE', '/api/holidays/:id', 'manager', c => [200, calendar.removeHoliday(c.db, c.p.id)]);
on('GET', '/api/calendar', 'any', c => [200, calendar.range(c.db, c.q)]);

for (const w of ['employees', 'employee']) {
  on('GET', `/api/${w}/open-slots`, 'any', c => [200, working.openSlots(c.db)]);
  on('GET', `/api/${w}/:id/events`, 'any', c => {
    records.get(c.db, 'employee', c.p.id, { includeDeleted: true }); // 404 for an unknown employee
    return [200, events.list(c.db, Number(c.p.id))];
  });
  on('GET', `/api/${w}/:id/photo`, 'any', c => { const { mime, buffer } = photos.get(c.db, c.p.id); return [200, buffer, null, mime]; });
  on('PUT', `/api/${w}/:id/photo`, 'write', c => [200, photos.put(c.db, c.p.id, c.body)]);
  on('DELETE', `/api/${w}/:id/photo`, 'write', c => [200, photos.remove(c.db, c.p.id)]);
}

on('POST', '/api/employees/bulk', 'write', c => [200, bulk.update(c.db, c.user.id, c.body)]);
on('POST', '/api/employees/bulk/undo', 'write', c => [200, bulk.undo(c.db, c.user.id, c.body)]);

// Saved views belong to the signed-in user; every role may keep its own.
on('GET', '/api/views', 'any', c => [200, views.list(c.db, c.user.id, c.q)]);
on('POST', '/api/views', 'any', c => [201, views.create(c.db, c.user.id, c.body)]);
on('PATCH', '/api/views/:id', 'any', c => [200, views.update(c.db, c.user.id, c.p.id, c.body)]);
on('DELETE', '/api/views/:id', 'any', c => [200, views.remove(c.db, c.user.id, c.p.id)]);

on('GET', '/api/employees/:id/plans', 'any', c => [200, plans.list(c.db, c.p.id)]);
on('POST', '/api/employees/:id/plans', 'write', c => [201, plans.create(c.db, c.p.id, c.body, c.user.id)]);
on('POST', '/api/plans/:id/cancel', 'write', c => [200, plans.cancel(c.db, c.p.id)]);
on('POST', '/api/plans/:id/restore', 'write', c => [200, plans.restore(c.db, c.p.id)]);
on('GET', '/api/leaves/returning', 'any', c => [200, leaves.returningSoon(c.db, c.q)]);
on('GET', '/api/leaves', 'any', c => [200, leaves.list(c.db, c.q)]);
on('POST', '/api/leaves', 'write', c => [201, leaves.create(c.db, c.body)]);
on('POST', '/api/leaves/:id/cancel', 'write', c => [200, leaves.setStatus(c.db, c.p.id, 'cancelled')]);
on('POST', '/api/leaves/:id/restore', 'write', c => [200, leaves.setStatus(c.db, c.p.id, 'approved')]);
on('PATCH', '/api/leaves/:id', 'write', c => [200, leaves.update(c.db, c.p.id, c.body)]);

on('GET', '/api/daily-log', 'any', c => [200, attendance.dailyLog(c.db, c.q)]);
on('POST', '/api/daily-log/match', 'write', c => [200, attendance.match(c.db, c.body)]);
on('POST', '/api/daily-log', 'write', c => [200, attendance.post(c.db, c.body)]);
on('PATCH', '/api/attendance/:employee_id/:date', 'write', c => [200, attendance.edit(c.db, c.p.employee_id, c.p.date, c.body)]);
on('DELETE', '/api/attendance/:employee_id/:date', 'write', c => [200, attendance.remove(c.db, c.p.employee_id, c.p.date)]);

on('GET', '/api/requirements', 'any', c => [200, manpower.listRequirements(c.db, c.q)]);
on('POST', '/api/requirements', 'manager', c => [201, manpower.upsertRequirement(c.db, c.body)]);
on('PATCH', '/api/requirements/:id', 'manager', c => [200, manpower.updateRequirement(c.db, c.p.id, c.body)]);
on('DELETE', '/api/requirements/:id', 'manager', c => [200, manpower.removeRequirement(c.db, c.p.id)]);
on('GET', '/api/manpower/check', 'any', c => [200, manpower.check(c.db, c.q)]);
on('GET', '/api/manpower', 'any', c => [200, manpower.manpower(c.db, c.q)]);
on('GET', '/api/dashboard', 'any', c => [200, dashboard(c.db, c.q)]);
on('GET', '/api/report/day', 'any', c => [200, dayReport(c.db, c.q)]);
on('GET', '/api/getting-started', 'any', c => [200, sample.progress(c.db)]);
on('POST', '/api/sample-data', 'manager', c => [201, sample.load(c.db)]);

// An export handler resolves to { name, buffer }; the router sends it as a download.
const download = (fn) => async c => { const { name, buffer } = await fn(c.db, c.q); return [200, buffer, name, XLSX]; };
on('GET', '/api/export/employees', 'any', download(exporter.employees));
on('GET', '/api/export/daily', 'any', download(exporter.daily));
on('GET', '/api/export/month', 'any', download(exporter.month));
on('GET', '/api/export/manpower', 'any', download(exporter.manpower));
on('GET', '/api/export/leaves', 'any', download(exporter.leaves));
on('POST', '/api/import/employees/preview', 'write', async c => [200, await importer.preview(c.db, c.body)], IMPORT_LIMIT);
on('POST', '/api/import/employees/commit', 'write', async c => [200, await importer.commit(c.db, c.body, { canCreate: c.user.role === 'manager' })], IMPORT_LIMIT);

on('GET', '/api/:entity', 'any', c => [200, records.list(c.db, entity(c.p.entity), c.q)]);
on('POST', '/api/:entity', entityRole, c => [201, records.create(c.db, entity(c.p.entity), c.body)]);
on('POST', '/api/:entity/:id/restore', entityRole, c => [200, records.restore(c.db, entity(c.p.entity), c.p.id)]);
on('GET', '/api/:entity/:id', 'any', c => [200, records.get(c.db, entity(c.p.entity), c.p.id, { includeArchived: flag(c, 'includeArchived'), includeDeleted: flag(c, 'includeDeleted') })]);
on('PATCH', '/api/:entity/:id', entityRole, c => [200, records.update(c.db, entity(c.p.entity), c.p.id, c.body)]);
on('DELETE', '/api/:entity/:id', entityRole, c => [200, records.remove(c.db, entity(c.p.entity), c.p.id)]);

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const tooBig = () => httpError(400, 'body_too_large', `Body is larger than ${limit / 1024 / 1024} MB`);
    if (Number(req.headers['content-length'] || 0) > limit) return reject(tooBig());
    const chunks = [];
    let size = 0;
    req.on('data', (c) => { size += c.length; if (size > limit) { chunks.length = 0; reject(tooBig()); } else chunks.push(c); });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function parseBody(text, req) {
  if (!text) return {};
  if (!/^application\/json\s*(;|$)/i.test(req.headers['content-type'] || '')) throw httpError(400, 'bad_content_type', 'Content-Type must be application/json');
  let body;
  try { body = JSON.parse(text); } catch { throw httpError(400, 'bad_json', 'Body is not valid JSON'); }
  if (body === null || typeof body !== 'object' || Array.isArray(body)) throw httpError(400, 'bad_json', 'Body must be a JSON object');
  return body;
}

function send(res, status, obj, filename, type) {
  if (Buffer.isBuffer(obj)) {
    // No filename: shown in the page (a photo); with one: a download.
    res.writeHead(status, filename ? { 'content-type': type, 'content-disposition': `attachment; filename="${filename}"` }
      : { 'content-type': type, 'cache-control': 'private, max-age=86400' }); // photo URLs carry ?v=photo_at, so a new photo is a new URL
    return res.end(obj);
  }
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(obj));
}

// ---- static files: the page in web/. Public, GET/HEAD only, allowlisted types (nosniff is on, so the type must be right) ----
const WEB = path.join(__dirname, '..', 'web');
// In the exe, web/ is inside the single executable: build.js ships it as SEA assets named "web/...".
let sea = false;
try { sea = require('node:sea').isSea(); } catch { /* older node: not packaged */ }
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2', '.txt': 'text/plain; charset=utf-8',
};
function serveStatic(req, res, pathname) {
  let rel;
  try { rel = decodeURIComponent(pathname); } catch { throw httpError(400, 'bad_path', 'Bad URL encoding'); }
  if (rel === '/') rel = '/index.html';
  // NUL and ':' (NTFS streams like file::$DATA) never belong in a page path; '\' is a separator on Windows, so resolve after decoding.
  if (/[\0:]/.test(rel)) throw httpError(404, 'not_found', 'Not found');
  const file = path.resolve(WEB, '.' + rel);
  const type = TYPES[path.extname(file).toLowerCase()];
  if (!file.startsWith(WEB + path.sep) || !type) throw httpError(404, 'not_found', 'Not found');
  let body;
  if (sea) {
    try {
      const a = require('node:sea').getAsset('web/' + path.relative(WEB, file).split(path.sep).join('/'));
      body = Buffer.isBuffer(a) ? a : Buffer.from(a); // getAsset gives an ArrayBuffer (or a string for text)
    } catch { throw httpError(404, 'not_found', 'Not found'); } // missing asset
  } else {
    try { body = fs.readFileSync(file); } catch { throw httpError(404, 'not_found', 'Not found'); } // missing file or a directory
  }
  res.writeHead(200, { 'content-type': type, 'content-length': body.length });
  res.end(req.method === 'HEAD' ? undefined : body);
}

// The client address is the socket's. Behind the local nginx (hosted) it is the last X-Forwarded-For entry.
function clientIp(req, mode) {
  const ip = req.socket.remoteAddress || '';
  const fwd = req.headers['x-forwarded-for'];
  return mode === 'hosted' && ip === '127.0.0.1' && fwd ? String(fwd).split(',').pop().trim() : ip;
}

// getDb and getPort are functions: tests listen on port 0 and learn the port only after listen(), and restore/delete swap the database.
// app carries what restore, backups and delete need (dir, mode, replace()).
function createHandler(getDb, getPort, app) {
  return async (req, res) => {
    for (const [k, v] of Object.entries({
      'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', 'x-frame-options': 'DENY',
      'cross-origin-opener-policy': 'same-origin', 'cache-control': 'no-store',
    })) res.setHeader(k, v);
    try {
      const port = getPort();
      const hosts = [`127.0.0.1:${port}`, `localhost:${port}`];
      if (!hosts.includes(req.headers.host)) throw httpError(403, 'forbidden_host', 'Host not allowed');
      const write = WRITES.has(req.method);
      const origin = req.headers.origin;
      if (write && origin !== undefined && !hosts.some(h => origin === 'http://' + h)) throw httpError(403, 'forbidden_origin', 'Origin not allowed');

      const url = new URL(req.url, 'http://127.0.0.1');
      const isApi = url.pathname === '/api' || url.pathname.startsWith('/api/');
      if (!isApi && (req.method === 'GET' || req.method === 'HEAD')) return serveStatic(req, res, url.pathname);
      // Quit only ends the process, so it works before setup too (an install or uninstall may meet a fresh copy).
      if (req.method === 'POST' && url.pathname === '/api/quit') { res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' }); res.end('{"ok":true}'); return setTimeout(() => process.exit(0), 100); }
      let hit = null;
      for (const r of routes) {
        const m = r.method === req.method && r.re.exec(url.pathname);
        if (m) { hit = { r, m }; break; }
      }
      if (!hit) throw httpError(404, 'not_found', 'Not found');
      let p;
      try { p = Object.fromEntries(hit.r.names.map((n, i) => [n, decodeURIComponent(hit.m[i + 1])])); }
      catch { throw httpError(400, 'bad_path', 'Bad URL encoding'); }

      const db = getDb();
      const c = { db, app, mode: app.mode, req, res, p, q: url.searchParams, body: {}, ip: clientIp(req, app.mode), user: null, session: null };
      const isSetup = url.pathname === '/api/setup';
      if (!isSetup && auth.needsSetup(db)) throw httpError(409, 'setup_required', 'Setup is not done yet');

      const found = isSetup ? null : auth.authenticate(c);
      if (found) { c.user = found.user; c.session = found.session; plans.applyDue(db); } // planned changes whose day has come
      const role = typeof hit.r.role === 'function' ? hit.r.role(c) : hit.r.role;
      if (role !== 'public') {
        if (!c.user) throw httpError(401, 'unauthorized', 'Sign in first');
        if (!ALLOWED[role].includes(c.user.role)) throw httpError(403, 'forbidden', 'Not allowed for your role');
      }

      if (write) c.body = parseBody(await readBody(req, hit.r.limit), req);
      const [status, out, filename, type] = await hit.r.fn(c);
      send(res, status, out, filename, type);
    } catch (e) {
      if (!e.status) { console.error(e); return send(res, 500, { error: 'Internal error', code: 'internal' }); }
      send(res, e.status, { error: e.message, code: e.code, ...e.extra });
      if (e.code === 'body_too_large') res.on('finish', () => req.destroy());
    }
  };
}

module.exports = { createHandler };
