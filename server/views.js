'use strict';
// Saved views: a user's named list states (search, filters, columns). Each user sees only their own.
const { ENTITIES } = require('./entities');
const { httpError } = require('./validate');

const bad = (msg) => httpError(400, 'invalid_value', msg);
const now = () => new Date().toISOString();
const MAX_VIEWS = 50;       // per user and entity
const MAX_QUERY = 4096;     // bytes of JSON

const shape = (r) => ({ id: r.id, entity: r.entity, name: r.name, query: JSON.parse(r.query), created_at: r.created_at, updated_at: r.updated_at });

function entityOf(v) {
  if (typeof v !== 'string' || !Object.hasOwn(ENTITIES, v)) throw bad('entity must be one of: ' + Object.keys(ENTITIES).join(', '));
  return v;
}

function clean(b, partial) {
  const out = {};
  if (!partial || 'name' in b) {
    if (typeof b.name !== 'string' || !b.name.trim() || b.name.trim().length > 60) throw bad('name must be text, 1 to 60 characters');
    out.name = b.name.trim();
  }
  if (!partial || 'query' in b) {
    if (b.query === null || typeof b.query !== 'object' || Array.isArray(b.query)) throw bad('query must be an object');
    out.query = JSON.stringify(b.query);
    if (Buffer.byteLength(out.query) > MAX_QUERY) throw bad(`query is larger than ${MAX_QUERY} bytes`);
  }
  for (const k of Object.keys(b)) if (!['name', 'query', 'entity'].includes(k)) throw bad(`unknown field "${k}"`);
  return out;
}

const dupGuard = (fn) => {
  try { return fn(); } catch (e) {
    if (/UNIQUE constraint/.test(e.message)) throw httpError(409, 'duplicate', 'You already have a view with that name');
    throw e;
  }
};

// Another user's view answers 404, the same as a missing one.
function own(db, userId, id) {
  const row = /^\d+$/.test(String(id)) && db.prepare('SELECT * FROM saved_views WHERE id = ? AND user_id = ?').get(Number(id), userId);
  if (!row) throw httpError(404, 'not_found', 'View not found');
  return row;
}

function list(db, userId, qs) {
  const entity = entityOf(qs.get('entity') || 'employee');
  return db.prepare('SELECT * FROM saved_views WHERE user_id = ? AND entity = ? ORDER BY id').all(userId, entity).map(shape);
}

function create(db, userId, b) {
  const entity = entityOf(b.entity ?? 'employee');
  const v = clean(b, false);
  if (db.prepare('SELECT COUNT(*) AS n FROM saved_views WHERE user_id = ? AND entity = ?').get(userId, entity).n >= MAX_VIEWS) {
    throw httpError(409, 'limit_reached', `Limit reached: at most ${MAX_VIEWS} saved views`, { limit: MAX_VIEWS });
  }
  const t = now();
  const r = dupGuard(() => db.prepare('INSERT INTO saved_views (user_id, entity, name, query, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
    .run(userId, entity, v.name, v.query, t, t));
  return shape(db.prepare('SELECT * FROM saved_views WHERE id = ?').get(r.lastInsertRowid));
}

function update(db, userId, id, b) {
  const row = own(db, userId, id);
  if ('entity' in b && b.entity !== row.entity) throw bad('entity cannot change');
  const v = clean(b, true);
  dupGuard(() => db.prepare('UPDATE saved_views SET name = ?, query = ?, updated_at = ? WHERE id = ?')
    .run(v.name ?? row.name, v.query ?? row.query, now(), row.id));
  return shape(db.prepare('SELECT * FROM saved_views WHERE id = ?').get(row.id));
}

function remove(db, userId, id) {
  const row = own(db, userId, id);
  db.prepare('DELETE FROM saved_views WHERE id = ?').run(row.id);
  return { ok: true };
}

module.exports = { list, create, update, remove, MAX_VIEWS };
