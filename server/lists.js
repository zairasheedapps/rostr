'use strict';
// Pick lists (positions, shifts, vendors) and the statuses table.
const { LISTS, GROUPS } = require('./entities');
const { httpError, keyFromLabel, KEY_RE } = require('./validate');
const { tx } = require('./db');

const bad = (msg) => httpError(400, 'invalid_value', msg);
const now = () => new Date().toISOString();
const dup = () => httpError(409, 'duplicate', 'That value already exists');

// Maps a UNIQUE violation to 409 and lets everything else through.
function guard(fn) {
  try { return fn(); } catch (e) { if (/UNIQUE constraint/.test(e.message)) throw dup(); throw e; }
}

function cleanText(v, name, max = 100) {
  if (typeof v !== 'string' || !v.trim() || v.length > max) throw bad(`${name} must be text, 1 to ${max} characters`);
  return v.trim();
}

function column(list) {
  if (!Object.hasOwn(LISTS, list)) throw httpError(404, 'not_found', 'Unknown list');
  return LISTS[list];
}

const getList = (db, list, id) => {
  const row = /^\d+$/.test(String(id)) && db.prepare('SELECT * FROM lists WHERE list = ? AND id = ?').get(list, Number(id));
  if (!row) throw httpError(404, 'not_found', 'List value not found');
  return row;
};

function listValues(db, list, includeArchived) {
  column(list);
  const where = includeArchived ? '' : ' AND archived_at IS NULL';
  return db.prepare(`SELECT * FROM lists WHERE list = ?${where} ORDER BY sort, id`).all(list);
}

function addValue(db, list, b) {
  column(list);
  const value = cleanText(b.value, 'value');
  const sort = db.prepare('SELECT COALESCE(MAX(sort), 0) + 1 AS n FROM lists WHERE list = ?').get(list).n;
  const r = guard(() => db.prepare('INSERT INTO lists (list, value, sort) VALUES (?, ?, ?)').run(list, value, sort));
  return getList(db, list, r.lastInsertRowid);
}

// A rename also rewrites the worker column, so records keep pointing at the same thing.
function renameValue(db, list, id, b) {
  const col = column(list);
  return tx(db, () => {
    const row = getList(db, list, id);
    if (b.value !== undefined) {
      const value = cleanText(b.value, 'value');
      guard(() => db.prepare('UPDATE lists SET value = ? WHERE id = ?').run(value, row.id));
      db.prepare(`UPDATE workers SET ${col} = ? WHERE ${col} = ?`).run(value, row.value);
    }
    return getList(db, list, row.id);
  });
}

function setValueArchived(db, list, id, archived) {
  column(list);
  const row = getList(db, list, id);
  db.prepare('UPDATE lists SET archived_at = ? WHERE id = ?').run(archived ? now() : null, row.id);
  return getList(db, list, row.id);
}

// ---- statuses ----

function listStatuses(db, includeArchived) {
  const where = includeArchived ? '' : ' WHERE archived_at IS NULL';
  return db.prepare(`SELECT * FROM statuses${where} ORDER BY sort, id`).all();
}

const getStatus = (db, id) => {
  const row = /^\d+$/.test(String(id)) && db.prepare('SELECT * FROM statuses WHERE id = ?').get(Number(id));
  if (!row) throw httpError(404, 'not_found', 'Status not found');
  return row;
};

const cleanGroup = (g) => { if (!GROUPS.includes(g)) throw bad(`group must be one of ${GROUPS.join(', ')}`); return g; };
const cleanColor = (c) => { if (c !== null && (typeof c !== 'string' || c.length > 30)) throw bad('color must be text or null'); return c; };

function addStatus(db, b) {
  const label = cleanText(b.label, 'label');
  const value = b.value === undefined ? keyFromLabel(label) : b.value;
  if (typeof value !== 'string' || !KEY_RE.test(value)) throw bad('value must be lowercase letters, digits and _');
  const sort = db.prepare('SELECT COALESCE(MAX(sort), 0) + 1 AS n FROM statuses').get().n;
  const r = guard(() => db.prepare('INSERT INTO statuses (value, label, "group", color, sort) VALUES (?, ?, ?, ?, ?)')
    .run(value, label, cleanGroup(b.group), cleanColor(b.color === undefined ? null : b.color), sort));
  return getStatus(db, r.lastInsertRowid);
}

function updateStatus(db, id, b) {
  const row = getStatus(db, id);
  if (b.value !== undefined && b.value !== row.value) throw bad('a status value never changes');
  const label = b.label === undefined ? row.label : cleanText(b.label, 'label');
  const group = b.group === undefined ? row.group : cleanGroup(b.group);
  const color = b.color === undefined ? row.color : cleanColor(b.color);
  const sort = b.sort === undefined ? row.sort : b.sort;
  if (!Number.isInteger(sort)) throw bad('sort must be an integer');
  db.prepare('UPDATE statuses SET label = ?, "group" = ?, color = ?, sort = ? WHERE id = ?').run(label, group, color, sort, row.id);
  return getStatus(db, row.id);
}

function setStatusArchived(db, id, archived) {
  const row = getStatus(db, id);
  db.prepare('UPDATE statuses SET archived_at = ? WHERE id = ?').run(archived ? now() : null, row.id);
  return getStatus(db, row.id);
}

// App logic asks for the group, never for a status value.
function statusGroup(db, value) {
  const r = db.prepare('SELECT "group" AS g FROM statuses WHERE value = ?').get(value);
  return r ? r.g : null;
}

module.exports = { listValues, addValue, renameValue, setValueArchived, listStatuses, addStatus, updateStatus, setStatusArchived, statusGroup };
