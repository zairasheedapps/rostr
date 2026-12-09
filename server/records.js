'use strict';
// Generic CRUD, search and filter for every entity in entities.js.
const { ENTITIES } = require('./entities');
const fields = require('./fields');
const { checkValue, httpError, checkLimit } = require('./validate');
const { tx } = require('./db');
const { today } = require('./dates');
const events = require('./events');
const working = require('./working');

const bad = (msg) => httpError(400, 'invalid_value', msg);
const now = () => new Date().toISOString();
const marks = (n) => Array(n).fill('?').join(', ');

function write(fn) {
  try { return fn(); } catch (e) {
    if (/UNIQUE constraint/.test(e.message)) throw httpError(409, 'duplicate', 'A live record with the same unique value already exists');
    throw e;
  }
}

function getRow(db, entity, id, includeDeleted) {
  const row = /^\d+$/.test(String(id)) && db.prepare(`SELECT * FROM ${ENTITIES[entity].table} WHERE id = ?`).get(Number(id));
  if (!row || (row.deleted_at && !includeDeleted)) throw httpError(404, 'not_found', 'Record not found');
  return row;
}

// activeKeys null = show every stored custom value (includeArchived).
function shape(entity, row, activeKeys) {
  const out = { id: row.id };
  for (const d of ENTITIES[entity].core) out[d.key] = d.type === 'yesno' ? !!row[d.key] : row[d.key];
  const custom = JSON.parse(row.custom);
  out.custom = activeKeys ? Object.fromEntries(Object.entries(custom).filter(([k]) => activeKeys.has(k))) : custom;
  out.created_at = row.created_at; out.updated_at = row.updated_at; out.deleted_at = row.deleted_at;
  if (entity === 'employee') out.photo_at = row.photo_at || null;
  return out;
}

const activeKeys = (db, entity) => new Set(fields.list(db, entity, false).map(f => f.key));

// Core values: checked per core definition, lookups hit the DB. Returns what to store.
function coreValue(db, d, v) {
  if (v === '') v = null;
  if (d.type !== 'list' && d.type !== 'ref') {
    const out = checkValue(d, v);
    return d.type === 'yesno' && out !== null ? +out : out;
  }
  if (v === null) { if (d.required) throw bad(`${d.label} is required`); return null; }
  let found;
  if (d.type === 'ref' && d.ref === 'employee') found = Number.isInteger(v) && db.prepare('SELECT 1 FROM employees WHERE id = ?').get(v); // may be deleted or offboarded
  else if (d.type === 'ref') found = Number.isInteger(v) && db.prepare('SELECT 1 FROM sites WHERE id = ? AND deleted_at IS NULL').get(v);
  else if (d.list === 'statuses') found = typeof v === 'string' && db.prepare('SELECT 1 FROM statuses WHERE value = ?').get(v);
  else found = typeof v === 'string' && db.prepare('SELECT 1 FROM lists WHERE list = ? AND value = ?').get(d.list, v);
  if (!found) throw bad(`${d.label}: unknown value`);
  return v;
}

// Only keys of active custom fields pass; a required field must be present on create.
function customValues(db, entity, input, isCreate) {
  if (input === undefined) input = {};
  if (input === null || typeof input !== 'object' || Array.isArray(input)) throw bad('custom must be an object');
  const defs = new Map(fields.list(db, entity, false).map(f => [f.key, f]));
  const out = {};
  for (const key of Object.keys(input)) {
    const def = defs.get(key);
    if (!def) throw bad(`unknown or archived custom field "${key}"`);
    out[key] = checkValue(def, input[key]);
  }
  if (isCreate) for (const def of defs.values()) if (!(def.key in out)) checkValue(def, null); // throws if required
  return out;
}

// Reads core keys from the body; anything else is a 400.
function coreFromBody(db, entity, body, isCreate) {
  const E = ENTITIES[entity];
  const known = new Set(E.core.map(d => d.key));
  for (const k of Object.keys(body)) if (k !== 'custom' && !known.has(k)) throw bad(`unknown field "${k}"`);
  const cols = {};
  for (const d of E.core) {
    if (d.key in body) cols[d.key] = coreValue(db, d, body[d.key]);
    else if (isCreate) {
      if (d.default !== undefined) cols[d.key] = coreValue(db, d, d.default);
      else if (d.required) throw bad(`${d.label} is required`);
    }
  }
  return cols;
}

// Replacement link rules on the final state: not itself, and the type goes with the link.
function replacementRules(row, cols) {
  if (cols.replaces_id === null && !('replacement_type' in cols)) cols.replacement_type = null;
  const id = 'replaces_id' in cols ? cols.replaces_id : (row ? row.replaces_id : null);
  const type = 'replacement_type' in cols ? cols.replacement_type : (row ? row.replacement_type : null);
  if (id !== null && row && id === row.id) throw bad('An employee cannot replace themselves');
  if (id !== null && type === null) throw bad('replacement_type is required with replaces_id');
  if (id === null && type !== null) throw bad('replacement_type needs replaces_id');
}

// Employees and sites are capped per workspace (live rows only).
function limitFor(db, entity) {
  if (entity === 'employee') checkLimit(db, 'employees', 'SELECT COUNT(*) AS n FROM employees WHERE deleted_at IS NULL');
  if (entity === 'site') checkLimit(db, 'sites', 'SELECT COUNT(*) AS n FROM sites WHERE deleted_at IS NULL');
}

function create(db, entity, input) {
  const E = ENTITIES[entity];
  const isW = entity === 'employee';
  const { body, ev } = isW ? events.splitBody(input) : { body: input };
  return tx(db, () => {
    limitFor(db, entity);
    const cols = coreFromBody(db, entity, body, true);
    if (isW) replacementRules(null, cols);
    const custom = customValues(db, entity, body.custom, true);
    // Column names come from the fixed core definitions only.
    const names = [...Object.keys(cols), 'custom', 'created_at', 'updated_at'];
    const t = now();
    const r = write(() => db.prepare(`INSERT INTO ${E.table} (${names.join(', ')}) VALUES (${marks(names.length)})`)
      .run(...Object.values(cols), JSON.stringify(custom), t, t));
    if (isW) events.add(db, r.lastInsertRowid, 'created', null, null, ev.date, ev.note);
    return get(db, entity, r.lastInsertRowid);
  });
}

function update(db, entity, id, input) {
  const E = ENTITIES[entity];
  const isW = entity === 'employee';
  const { body, ev } = isW ? events.splitBody(input) : { body: input };
  return tx(db, () => {
    const row = getRow(db, entity, id);
    const cols = coreFromBody(db, entity, body, false);
    if (isW) replacementRules(row, cols);
    const custom = { ...JSON.parse(row.custom), ...customValues(db, entity, body.custom, false) };
    const sets = [...Object.keys(cols).map(k => `${k} = ?`), 'custom = ?', 'updated_at = ?'];
    write(() => db.prepare(`UPDATE ${E.table} SET ${sets.join(', ')} WHERE id = ?`)
      .run(...Object.values(cols), JSON.stringify(custom), now(), row.id));
    if (isW) events.track(db, row, cols, ev);
    return get(db, entity, row.id);
  });
}

function get(db, entity, id, { includeArchived = false, includeDeleted = false } = {}) {
  const out = shape(entity, getRow(db, entity, id, includeDeleted), includeArchived ? null : activeKeys(db, entity));
  return entity === 'employee' ? Object.assign(out, working.extras(db, out)) : out;
}

function remove(db, entity, id) {
  return tx(db, () => {
    const row = getRow(db, entity, id);
    if (entity === 'site') {
      const n = db.prepare('SELECT COUNT(*) AS n FROM employees WHERE site_id = ? AND deleted_at IS NULL').get(row.id).n;
      if (n) throw httpError(409, 'site_in_use', `${n} employees still belong to this site`, { count: n });
    }
    db.prepare(`UPDATE ${ENTITIES[entity].table} SET deleted_at = ?, updated_at = ? WHERE id = ?`).run(now(), now(), row.id);
    if (entity === 'employee') events.add(db, row.id, 'deleted', null, null, today(), null);
    return { ok: true };
  });
}

function restore(db, entity, id) {
  return tx(db, () => {
    const row = getRow(db, entity, id, true);
    if (row.deleted_at) limitFor(db, entity);
    write(() => db.prepare(`UPDATE ${ENTITIES[entity].table} SET deleted_at = NULL, updated_at = ? WHERE id = ?`).run(now(), row.id));
    if (entity === 'employee') events.add(db, row.id, 'restored', null, null, today(), null);
    return get(db, entity, row.id);
  });
}

// ---- list, search, filter ----

function convert(type, raw, name) {
  if (type === 'number' || type === 'ref') {
    const n = raw.trim() === '' ? NaN : Number(raw);
    if (!Number.isFinite(n)) throw bad(`filter ${name} needs a number`);
    return n;
  }
  if (type === 'yesno') {
    if (raw === 'true' || raw === '1') return 1;
    if (raw === 'false' || raw === '0') return 0;
    throw bad(`filter ${name} needs true or false`);
  }
  return raw;
}

function intParam(qs, name, fallback, min, max) {
  const raw = qs.get(name);
  if (raw === null) return fallback;
  const n = Number(raw);
  if (!/^\d+$/.test(raw) || n < min || n > max) throw bad(`${name} must be a whole number from ${min} to ${max}`);
  return n;
}

// The only place request text meets SQL text. Column names come from the fixed core
// definitions, custom keys from the fields table; every value is bound.
function buildQuery(db, entity, qs) {
  const E = ENTITIES[entity];
  const coreByKey = new Map(E.core.map(d => [d.key, d]));
  const custom = new Map(fields.list(db, entity, false).map(f => [f.key, f]));
  const where = [];
  const params = [];

  if (qs.get('includeDeleted') !== '1') where.push('deleted_at IS NULL');

  const q = qs.get('q');
  if (q) {
    const like = '%' + q.replace(/[\\%_]/g, '\\$&') + '%';
    const parts = [];
    for (const d of E.core) if (d.type === 'text') { parts.push(`${d.key} LIKE ? ESCAPE '\\'`); params.push(like); }
    for (const f of custom.values()) if (f.show_filter) { parts.push(`json_extract(custom, '$.' || ?) LIKE ? ESCAPE '\\'`); params.push(f.key, like); }
    where.push(`(${parts.join(' OR ')})`);
  }

  for (const [name, raw] of qs) {
    if (!name.startsWith('f.')) continue;
    const key = name.slice(2);
    if (coreByKey.has(key)) {
      where.push(`${key} = ?`);
      params.push(convert(coreByKey.get(key).type, raw, key));
    } else if (custom.has(key)) {
      where.push(`json_extract(custom, '$.' || ?) = ?`);
      params.push(key, convert(custom.get(key).type, raw, key));
    } else throw bad(`unknown filter field "${key}"`);
  }

  const sort = qs.get('sort') || 'id';
  const dir = (qs.get('dir') || 'asc').toLowerCase();
  if (dir !== 'asc' && dir !== 'desc') throw bad('dir must be asc or desc');
  const order = [];
  if (coreByKey.has(sort) || ['id', 'created_at', 'updated_at'].includes(sort)) order.push(`${sort} ${dir}`);
  else if (custom.has(sort)) order.push(`json_extract(custom, '$.' || ?) ${dir}`, sort);
  else throw bad(`cannot sort by "${sort}"`);

  return { where: where.length ? 'WHERE ' + where.join(' AND ') : '', params, order };
}

function list(db, entity, qs) {
  const page = intParam(qs, 'page', 1, 1, 1e6);
  const size = intParam(qs, 'size', 50, 1, 500);
  const { where, params, order } = buildQuery(db, entity, qs);
  const t = ENTITIES[entity].table;
  const total = db.prepare(`SELECT COUNT(*) AS n FROM ${t} ${where}`).get(...params).n;
  const orderSql = order[0] + ', id';
  const rows = db.prepare(`SELECT * FROM ${t} ${where} ORDER BY ${orderSql} LIMIT ? OFFSET ?`)
    .all(...params, ...order.slice(1), size, (page - 1) * size);
  const keys = qs.get('includeArchived') === '1' ? null : activeKeys(db, entity);
  const items = rows.map(r => shape(entity, r, keys));
  if (entity === 'employee' && items.length) {
    // status_since for the page in one query (the same rule as working.extras, which runs per record)
    const last = new Map(db.prepare(`SELECT employee_id, MAX(effective_date) AS d FROM events
      WHERE type = 'status' AND employee_id IN (${marks(items.length)}) GROUP BY employee_id`).all(...items.map(i => i.id)).map(r => [r.employee_id, r.d]));
    for (const i of items) i.status_since = last.get(i.id) || i.joining_date || i.created_at.slice(0, 10);
  }
  return { items, total };
}

module.exports = { create, update, get, remove, restore, list };
