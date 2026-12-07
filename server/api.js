'use strict';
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

const BODY_LIMIT = 1024 * 1024;
const IMPORT_LIMIT = 14 * 1024 * 1024; // a 10 MB xlsx is about 13.4 MB as base64 JSON
const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const WRITES = new Set(['POST', 'PATCH', 'PUT', 'DELETE']);

const routes = [];
function on(method, pattern, fn, limit = BODY_LIMIT) {
  const names = [...pattern.matchAll(/:(\w+)/g)].map(m => m[1]);
  routes.push({ method, names, re: new RegExp('^' + pattern.replace(/:\w+/g, '([^/]+)') + '$'), fn, limit });
}

// URL entity: singular (worker) or plural (workers).
function entity(name) {
  for (const n of [name, name.replace(/s$/, '')]) if (Object.hasOwn(ENTITIES, n)) return n;
  throw httpError(404, 'not_found', 'Unknown entity');
}
const flag = (c, name) => c.q.get(name) === '1';

// Specific routes first: the generic /api/:entity routes at the end would also match them.
on('GET', '/api/schema/:entity', c => [200, fields.schema(c.db, entity(c.p.entity))]);
on('GET', '/api/fields/:entity', c => [200, fields.list(c.db, entity(c.p.entity), flag(c, 'includeArchived'))]);
on('POST', '/api/fields/:entity/reorder', c => [200, fields.reorder(c.db, entity(c.p.entity), c.body.ids)]);
on('POST', '/api/fields/:entity', c => [201, fields.create(c.db, entity(c.p.entity), c.body)]);
on('PATCH', '/api/fields/:entity/:id', c => [200, fields.update(c.db, entity(c.p.entity), c.p.id, c.body)]);
on('POST', '/api/fields/:entity/:id/archive', c => [200, fields.setArchived(c.db, entity(c.p.entity), c.p.id, true)]);
on('POST', '/api/fields/:entity/:id/restore', c => [200, fields.setArchived(c.db, entity(c.p.entity), c.p.id, false)]);

on('GET', '/api/statuses', c => [200, lists.listStatuses(c.db, flag(c, 'includeArchived'))]);
on('POST', '/api/statuses', c => [201, lists.addStatus(c.db, c.body)]);
on('PATCH', '/api/statuses/:id', c => [200, lists.updateStatus(c.db, c.p.id, c.body)]);
on('POST', '/api/statuses/:id/archive', c => [200, lists.setStatusArchived(c.db, c.p.id, true)]);
on('POST', '/api/statuses/:id/restore', c => [200, lists.setStatusArchived(c.db, c.p.id, false)]);

on('GET', '/api/lists/:list', c => [200, lists.listValues(c.db, c.p.list, flag(c, 'includeArchived'))]);
on('POST', '/api/lists/:list', c => [201, lists.addValue(c.db, c.p.list, c.body)]);
on('PATCH', '/api/lists/:list/:id', c => [200, lists.renameValue(c.db, c.p.list, c.p.id, c.body)]);
on('POST', '/api/lists/:list/:id/archive', c => [200, lists.setValueArchived(c.db, c.p.list, c.p.id, true)]);
on('POST', '/api/lists/:list/:id/restore', c => [200, lists.setValueArchived(c.db, c.p.list, c.p.id, false)]);

on('GET', '/api/settings/calendar', c => [200, calendar.getCalendar(c.db)]);
on('PUT', '/api/settings/calendar', c => [200, calendar.setCalendar(c.db, c.body)]);
on('GET', '/api/holidays', c => [200, calendar.listHolidays(c.db, c.q)]);
on('POST', '/api/holidays', c => [201, calendar.addHoliday(c.db, c.body)]);
on('DELETE', '/api/holidays/:id', c => [200, calendar.removeHoliday(c.db, c.p.id)]);
on('GET', '/api/calendar', c => [200, calendar.range(c.db, c.q)]);

for (const w of ['workers', 'worker']) {
  on('GET', `/api/${w}/open-slots`, c => [200, working.openSlots(c.db)]);
  on('GET', `/api/${w}/:id/events`, c => {
    records.get(c.db, 'worker', c.p.id, { includeDeleted: true }); // 404 for an unknown worker
    return [200, events.list(c.db, Number(c.p.id))];
  });
}

on('GET', '/api/leaves/returning', c => [200, leaves.returningSoon(c.db, c.q)]);
on('GET', '/api/leaves', c => [200, leaves.list(c.db, c.q)]);
on('POST', '/api/leaves', c => [201, leaves.create(c.db, c.body)]);
on('POST', '/api/leaves/:id/cancel', c => [200, leaves.setStatus(c.db, c.p.id, 'cancelled')]);
on('POST', '/api/leaves/:id/restore', c => [200, leaves.setStatus(c.db, c.p.id, 'approved')]);
on('PATCH', '/api/leaves/:id', c => [200, leaves.update(c.db, c.p.id, c.body)]);

on('GET', '/api/daily-log', c => [200, attendance.dailyLog(c.db, c.q)]);
on('POST', '/api/daily-log/match', c => [200, attendance.match(c.db, c.body)]);
on('POST', '/api/daily-log', c => [200, attendance.post(c.db, c.body)]);
on('PATCH', '/api/attendance/:worker_id/:date', c => [200, attendance.edit(c.db, c.p.worker_id, c.p.date, c.body)]);
on('DELETE', '/api/attendance/:worker_id/:date', c => [200, attendance.remove(c.db, c.p.worker_id, c.p.date)]);

on('GET', '/api/requirements', c => [200, manpower.listRequirements(c.db, c.q)]);
on('POST', '/api/requirements', c => [201, manpower.upsertRequirement(c.db, c.body)]);
on('PATCH', '/api/requirements/:id', c => [200, manpower.updateRequirement(c.db, c.p.id, c.body)]);
on('DELETE', '/api/requirements/:id', c => [200, manpower.removeRequirement(c.db, c.p.id)]);
on('GET', '/api/manpower/check', c => [200, manpower.check(c.db, c.q)]);
on('GET', '/api/manpower', c => [200, manpower.manpower(c.db, c.q)]);
on('GET', '/api/dashboard', c => [200, dashboard(c.db, c.q)]);

// An export handler resolves to { name, buffer }; the router sends it as a download.
const download = (fn) => async c => { const { name, buffer } = await fn(c.db, c.q); return [200, buffer, name]; };
on('GET', '/api/export/workers', download(exporter.workers));
on('GET', '/api/export/daily', download(exporter.daily));
on('GET', '/api/export/month', download(exporter.month));
on('GET', '/api/export/manpower', download(exporter.manpower));
on('GET', '/api/export/leaves', download(exporter.leaves));
on('POST', '/api/import/workers/preview', async c => [200, await importer.preview(c.db, c.body)], IMPORT_LIMIT);
on('POST', '/api/import/workers/commit', async c => [200, await importer.commit(c.db, c.body)], IMPORT_LIMIT);

on('GET', '/api/:entity', c => [200, records.list(c.db, entity(c.p.entity), c.q)]);
on('POST', '/api/:entity', c => [201, records.create(c.db, entity(c.p.entity), c.body)]);
on('POST', '/api/:entity/:id/restore', c => [200, records.restore(c.db, entity(c.p.entity), c.p.id)]);
on('GET', '/api/:entity/:id', c => [200, records.get(c.db, entity(c.p.entity), c.p.id, { includeArchived: flag(c, 'includeArchived'), includeDeleted: flag(c, 'includeDeleted') })]);
on('PATCH', '/api/:entity/:id', c => [200, records.update(c.db, entity(c.p.entity), c.p.id, c.body)]);
on('DELETE', '/api/:entity/:id', c => [200, records.remove(c.db, entity(c.p.entity), c.p.id)]);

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

function send(res, status, obj, filename) {
  if (Buffer.isBuffer(obj)) {
    res.writeHead(status, { 'content-type': XLSX, 'content-disposition': `attachment; filename="${filename}"`, 'cache-control': 'no-store' });
    return res.end(obj);
  }
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  res.end(JSON.stringify(obj));
}

// getPort is a function because tests listen on port 0 and learn the port only after listen().
function createHandler(db, getPort) {
  return async (req, res) => {
    try {
      const port = getPort();
      const hosts = [`127.0.0.1:${port}`, `localhost:${port}`];
      if (!hosts.includes(req.headers.host)) throw httpError(403, 'forbidden_host', 'Host not allowed');
      const write = WRITES.has(req.method);
      const origin = req.headers.origin;
      if (write && origin !== undefined && !hosts.some(h => origin === 'http://' + h)) throw httpError(403, 'forbidden_origin', 'Origin not allowed');

      const url = new URL(req.url, 'http://127.0.0.1');
      let hit = null;
      for (const r of routes) {
        const m = r.method === req.method && r.re.exec(url.pathname);
        if (m) { hit = { r, m }; break; }
      }
      if (!hit) throw httpError(404, 'not_found', 'Not found');

      const body = write ? parseBody(await readBody(req, hit.r.limit), req) : {};
      let p;
      try { p = Object.fromEntries(hit.r.names.map((n, i) => [n, decodeURIComponent(hit.m[i + 1])])); }
      catch { throw httpError(400, 'bad_path', 'Bad URL encoding'); }
      const [status, out, filename] = await hit.r.fn({ db, p, q: url.searchParams, body });
      send(res, status, out, filename);
    } catch (e) {
      if (!e.status) { console.error(e); return send(res, 500, { error: 'Internal error', code: 'internal' }); }
      send(res, e.status, { error: e.message, code: e.code, ...e.extra });
      if (e.code === 'body_too_large') res.on('finish', () => req.destroy());
    }
  };
}

module.exports = { createHandler };
