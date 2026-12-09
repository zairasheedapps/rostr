'use strict';
const { ENTITIES, reserved } = require('./entities');
const { TYPES, httpError, checkValue, keyFromLabel, checkLimit } = require('./validate');
const { tx } = require('./db');

const bad = (msg, code = 'invalid_field') => httpError(400, code, msg);
const now = () => new Date().toISOString();

const shape = (r) => ({
  id: r.id, key: r.key, label: r.label, type: r.type, options: r.options ? JSON.parse(r.options) : null,
  required: !!r.required, section: r.section, sort: r.sort,
  show_list: !!r.show_list, show_filter: !!r.show_filter, show_export: !!r.show_export,
  builtin: !!r.builtin, archived_at: r.archived_at, remind_days: r.remind_days ?? null,
});

// Days ahead a date field warns on the dashboard: null (off) or 1 to 365, and only on date fields.
function cleanRemind(v, type) {
  if (v === null || v === undefined) return null;
  if (type !== 'date') throw bad('remind_days is only for date fields');
  if (!Number.isInteger(v) || v < 1 || v > 365) throw bad('remind_days must be a whole number from 1 to 365');
  return v;
}

function list(db, entity, includeArchived) {
  const where = includeArchived ? '' : ' AND archived_at IS NULL';
  return db.prepare(`SELECT * FROM fields WHERE entity = ?${where} ORDER BY sort, id`).all(entity).map(shape);
}

function getRow(db, entity, id) {
  const row = /^\d+$/.test(String(id)) && db.prepare('SELECT * FROM fields WHERE entity = ? AND id = ?').get(entity, Number(id));
  if (!row) throw httpError(404, 'not_found', 'Field not found');
  return row;
}

function cleanText(v, name, max) {
  if (typeof v !== 'string' || !v.trim() || v.length > max) throw bad(`${name} must be text, 1 to ${max} characters`);
  return v.trim();
}

function cleanOptions(o) {
  if (!Array.isArray(o) || !o.length || o.some(x => typeof x !== 'string' || !x.trim() || x.length > 100) || new Set(o).size !== o.length) {
    throw bad('options must be a list of unique, non-empty texts');
  }
  return o;
}

function flag(v, fallback, name) {
  if (v === undefined) return fallback;
  if (typeof v !== 'boolean') throw bad(`${name} must be true or false`);
  return v ? 1 : 0;
}

function uniqueKey(db, entity, label) {
  const base = keyFromLabel(label);
  const res = reserved(entity);
  if (res.has(base)) throw bad(`"${base}" is a core field key`, 'reserved_key');
  const taken = new Set(db.prepare('SELECT key FROM fields WHERE entity = ?').all(entity).map(r => r.key));
  let key = base;
  for (let n = 2; taken.has(key) || res.has(key); n++) {
    const suffix = '_' + n;
    key = base.slice(0, 40 - suffix.length) + suffix;
  }
  return key;
}

function create(db, entity, b) {
  const label = cleanText(b.label, 'label', 100);
  checkLimit(db, 'fields', 'SELECT COUNT(*) AS n FROM fields WHERE entity = ?', entity);
  if (!TYPES.includes(b.type)) throw bad('unknown type');
  const options = b.type === 'select' ? cleanOptions(b.options) : null;
  const key = uniqueKey(db, entity, label);
  const sort = db.prepare('SELECT COALESCE(MAX(sort), 0) + 1 AS n FROM fields WHERE entity = ?').get(entity).n;
  const section = b.section === undefined ? 'Details' : cleanText(b.section, 'section', 100);
  const remind = cleanRemind(b.remind_days, b.type);
  const t = now();
  const r = db.prepare(`INSERT INTO fields
    (entity, key, label, type, options, required, section, sort, show_list, show_filter, show_export, remind_days, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
    entity, key, label, b.type, options && JSON.stringify(options), flag(b.required, 0, 'required'), section, sort,
    flag(b.show_list, 0, 'show_list'), flag(b.show_filter, 0, 'show_filter'), flag(b.show_export, 1, 'show_export'), remind, t, t);
  return shape(getRow(db, entity, r.lastInsertRowid));
}

// Records holding a non-null value for this key, deleted ones too (their data must stay valid).
function holders(db, entity, key) {
  return db.prepare(`SELECT id, custom FROM ${ENTITIES[entity].table} WHERE json_extract(custom, '$.' || ?) IS NOT NULL`)
    .all(key).map(r => ({ id: r.id, custom: JSON.parse(r.custom) }));
}

function setValue(db, entity, h, key, value) {
  h.custom[key] = value;
  db.prepare(`UPDATE ${ENTITIES[entity].table} SET custom = ? WHERE id = ?`).run(JSON.stringify(h.custom), h.id);
}

function update(db, entity, id, b) {
  return tx(db, () => {
    const cur = shape(getRow(db, entity, id));
    const next = { ...cur };
    if (b.label !== undefined) next.label = cleanText(b.label, 'label', 100);
    if (b.section !== undefined) next.section = cleanText(b.section, 'section', 100);
    if (b.type !== undefined) { if (!TYPES.includes(b.type)) throw bad('unknown type'); next.type = b.type; }
    for (const k of ['required', 'show_list', 'show_filter', 'show_export']) next[k] = !!flag(b[k], +cur[k], k);
    // a type change away from date drops the reminder
    next.remind_days = b.remind_days !== undefined ? cleanRemind(b.remind_days, next.type) : next.type === 'date' ? cur.remind_days : null;

    const bothSelect = cur.type === 'select' && next.type === 'select';
    const renames = bothSelect && b.optionRenames ? b.optionRenames : {};
    if (typeof renames !== 'object' || Array.isArray(renames)) throw bad('optionRenames must be an object');
    if (next.type !== 'select') next.options = null;
    else if (b.options !== undefined) next.options = cleanOptions(b.options);
    else if (bothSelect) next.options = cleanOptions(cur.options.map(o => (Object.hasOwn(renames, o) ? renames[o] : o)));
    else throw bad('options are needed for a select field');

    if (next.type !== cur.type) {
      const probe = { label: next.label, type: next.type, options: next.options };
      const failing = holders(db, entity, cur.key).filter(h => { try { checkValue(probe, h.custom[cur.key]); return false; } catch { return true; } });
      if (failing.length) throw httpError(409, 'type_change_blocked', `${failing.length} records hold values that do not fit ${next.type}`, { count: failing.length });
    }

    if (bothSelect) {
      for (const [from, to] of Object.entries(renames)) {
        if (!cur.options.includes(from) || !next.options.includes(to)) throw bad('optionRenames must map an existing option to a new option');
      }
      const removed = cur.options.filter(o => !next.options.includes(o) && !Object.hasOwn(renames, o));
      const rows = holders(db, entity, cur.key);
      const inUse = rows.filter(h => removed.includes(h.custom[cur.key]));
      let replacement = null;
      if (inUse.length) {
        if (!Object.hasOwn(b, 'replaceWith')) throw httpError(409, 'option_in_use', `${inUse.length} records use a removed option`, { count: inUse.length });
        replacement = b.replaceWith;
        if (replacement !== null && !next.options.includes(replacement)) throw bad('replaceWith must be null or one of the options');
      }
      for (const h of rows) {
        const v = h.custom[cur.key];
        if (Object.hasOwn(renames, v)) setValue(db, entity, h, cur.key, renames[v]);
        else if (removed.includes(v)) setValue(db, entity, h, cur.key, replacement);
      }
    }

    db.prepare(`UPDATE fields SET label = ?, type = ?, options = ?, required = ?, section = ?,
      show_list = ?, show_filter = ?, show_export = ?, remind_days = ?, updated_at = ? WHERE id = ?`).run(
      next.label, next.type, next.options && JSON.stringify(next.options), +next.required, next.section,
      +next.show_list, +next.show_filter, +next.show_export, next.remind_days, now(), cur.id);
    return shape(getRow(db, entity, cur.id));
  });
}

function setArchived(db, entity, id, archived) {
  const row = getRow(db, entity, id);
  db.prepare('UPDATE fields SET archived_at = ?, updated_at = ? WHERE id = ?').run(archived ? now() : null, now(), row.id);
  return shape(getRow(db, entity, row.id));
}

function reorder(db, entity, ids) {
  if (!Array.isArray(ids) || !ids.every(Number.isInteger)) throw bad('ids must be a list of field ids');
  return tx(db, () => {
    ids.forEach((id, i) => { getRow(db, entity, id); db.prepare('UPDATE fields SET sort = ? WHERE id = ?').run(i + 1, id); });
    return list(db, entity, true);
  });
}

// Everything a UI needs to draw forms, tables, filters and exports for an entity.
function schema(db, entity) {
  const stored = db.prepare('SELECT value FROM settings WHERE key = ?').get('labels.' + entity);
  const labels = stored ? JSON.parse(stored.value) : {};
  const core = ENTITIES[entity].core.map(d => {
    const { default: _d, ...rest } = d;
    return { ...rest, label: labels[d.key] || d.label, required: !!d.required };
  });
  const custom = list(db, entity, false).map(({ archived_at, ...f }) => f);
  const sections = [...new Set(custom.map(f => f.section))];
  return { entity, core, custom, sections };
}

module.exports = { list, create, update, setArchived, reorder, schema };
