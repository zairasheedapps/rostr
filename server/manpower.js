'use strict';
// Requirements (how many people a site needs per position) and the gap report built from them.
const { httpError } = require('./validate');
const { day } = require('./dates');
const leaves = require('./leaves');
const { workingOn, openSlots } = require('./working');

const bad = (m) => httpError(400, 'invalid_value', m);
const num = (v) => /^\d+$/.test(String(v));

const getReq = (db, id) => {
  const r = num(id) && db.prepare('SELECT * FROM requirements WHERE id = ?').get(Number(id));
  if (!r) throw httpError(404, 'not_found', 'Requirement not found');
  return r;
};

function cleanRequired(v) {
  if (!Number.isInteger(v) || v < 0) throw bad('required must be a whole number, 0 or more');
  return v;
}
function cleanNotes(v) {
  if (v === undefined || v === null || v === '') return null;
  if (typeof v !== 'string' || v.length > 500) throw bad('notes: text up to 500 characters');
  return v;
}

function listRequirements(db, qs) {
  const s = qs.get('site_id');
  if (s !== null) {
    if (!num(s)) throw bad('site_id must be a number');
    return db.prepare('SELECT * FROM requirements WHERE site_id = ? ORDER BY position').all(Number(s));
  }
  return db.prepare('SELECT * FROM requirements ORDER BY site_id, position').all();
}

// POST is an upsert on (site_id, position).
function upsertRequirement(db, b) {
  if (!Number.isInteger(b.site_id) || !db.prepare('SELECT 1 FROM sites WHERE id = ? AND deleted_at IS NULL').get(b.site_id)) throw bad('site_id: unknown site');
  if (typeof b.position !== 'string' || !db.prepare("SELECT 1 FROM lists WHERE list = 'positions' AND value = ?").get(b.position)) throw bad('position: unknown value');
  db.prepare(`INSERT INTO requirements (site_id, position, required, notes) VALUES (?, ?, ?, ?)
    ON CONFLICT(site_id, position) DO UPDATE SET required = excluded.required, notes = excluded.notes`)
    .run(b.site_id, b.position, cleanRequired(b.required), cleanNotes(b.notes));
  return db.prepare('SELECT * FROM requirements WHERE site_id = ? AND position = ?').get(b.site_id, b.position);
}

function updateRequirement(db, id, b) {
  const r = getReq(db, id);
  const required = b.required === undefined ? r.required : cleanRequired(b.required);
  const notes = b.notes === undefined ? r.notes : cleanNotes(b.notes);
  db.prepare('UPDATE requirements SET required = ?, notes = ? WHERE id = ?').run(required, notes, r.id);
  return getReq(db, r.id);
}

function removeRequirement(db, id) {
  const r = getReq(db, id);
  db.prepare('DELETE FROM requirements WHERE id = ?').run(r.id);
  return r; // returned so the UI can undo
}

const SUM = ['required', 'active', 'on_leave', 'roster', 'vacant', 'shortage', 'to_be_filled', 'to_be_added', 'excess', 'gap'];
const sum = (rows) => Object.fromEntries(SUM.map(k => [k, rows.reduce((n, r) => n + r[k], 0)]));
const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

// One row per site x position that has a requirement, an employee working on D, or an open slot.
// Employees with no site or no position cannot be matched to a requirement and are left out.
function compute(db, D) {
  const sites = new Map(db.prepare('SELECT id, name FROM sites WHERE deleted_at IS NULL').all().map(s => [s.id, s.name]));
  const posSort = new Map(db.prepare("SELECT value, sort FROM lists WHERE list = 'positions'").all().map(p => [p.value, p.sort]));
  const cells = new Map();
  const cell = (site_id, position) => {
    const k = site_id + '|' + position;
    if (!cells.has(k)) cells.set(k, { site_id, site: sites.get(site_id), position, required: 0, active: 0, on_leave: 0, vacant: 0 });
    return cells.get(k);
  };
  for (const r of db.prepare('SELECT * FROM requirements').all()) if (sites.has(r.site_id)) cell(r.site_id, r.position).required = r.required;
  const onLeave = leaves.onLeaveIds(db, D);
  for (const w of workingOn(db, D)) {
    if (!sites.has(w.site_id) || w.position === null) continue;
    const c = cell(w.site_id, w.position);
    c.active++;
    if (onLeave.has(w.id)) c.on_leave++;
  }
  for (const s of openSlots(db, D)) if (sites.has(s.site_id) && s.position !== null) cell(s.site_id, s.position).vacant++;

  const rows = [...cells.values()].map((c) => {
    const roster = c.active; // employees on leave still hold their seat
    const shortage = Math.max(0, c.required - roster);
    const to_be_filled = Math.min(c.vacant, shortage);
    return { ...c, roster, shortage, to_be_filled, to_be_added: shortage - to_be_filled, excess: Math.max(0, roster - c.required), gap: roster - c.required };
  }).sort((a, b) => cmp(a.site, b.site) || cmp(posSort.get(a.position) ?? 1e9, posSort.get(b.position) ?? 1e9) || cmp(a.position, b.position));

  const site_totals = [];
  for (const r of rows) {
    let t = site_totals[site_totals.length - 1];
    if (!t || t.site_id !== r.site_id) site_totals.push(t = { site_id: r.site_id, site: r.site, rows: [] });
    t.rows.push(r);
  }
  return { date: D, rows, site_totals: site_totals.map(({ rows: rs, ...t }) => ({ ...t, ...sum(rs) })), total: sum(rows) };
}

const manpower = (db, qs) => compute(db, day(qs.get('date'), 'date', { allowFuture: true }));

// full = roster >= required; has_requirement tells the UI whether "full" is meaningful.
function check(db, qs) {
  const s = qs.get('site_id'), position = qs.get('position');
  if (!num(s) || !position) throw bad('site_id and position are needed');
  const site_id = Number(s);
  const req = db.prepare('SELECT required FROM requirements WHERE site_id = ? AND position = ?').get(site_id, position);
  const roster = workingOn(db, day()).filter(w => w.site_id === site_id && w.position === position).length;
  const required = req ? req.required : 0;
  return { required, roster, full: roster >= required, has_requirement: !!req };
}

module.exports = { listRequirements, upsertRequirement, updateRequirement, removeRequirement, compute, manpower, check };
