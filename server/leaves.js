'use strict';
// Leave is a dated record, never an employee status. An employee is on leave on D when an approved leave covers D.
const { httpError, isDate } = require('./validate');
const { today, addDays } = require('./dates');
const { tx } = require('./db');
const calendar = require('./calendar');
const events = require('./events');

const bad = (m) => httpError(400, 'invalid_value', m);
const now = () => new Date().toISOString();

const getRow = (db, id) => {
  const r = /^\d+$/.test(String(id)) && db.prepare('SELECT * FROM leaves WHERE id = ?').get(Number(id));
  if (!r) throw httpError(404, 'not_found', 'Leave not found');
  return r;
};

const date = (v, name) => { if (!isDate(v)) throw bad(`${name} must be a date as YYYY-MM-DD`); return v; };
function cleanReason(v) {
  if (v === undefined || v === null || v === '') return null;
  if (typeof v !== 'string' || v.length > 500) throw bad('reason: text up to 500 characters');
  return v;
}
function cleanType(db, v) {
  if (typeof v !== 'string' || !db.prepare("SELECT 1 FROM lists WHERE list = 'leave_types' AND value = ?").get(v)) throw bad('type: unknown leave type');
  return v;
}

// Overlap with another approved leave of the same employee; ignores off days on purpose.
function checkOverlap(db, employeeId, from, to, exceptId = 0) {
  const o = db.prepare("SELECT * FROM leaves WHERE employee_id = ? AND status = 'approved' AND id != ? AND from_date <= ? AND to_date >= ?")
    .get(employeeId, exceptId, to, from);
  if (o) throw httpError(409, 'leave_overlap', 'Overlaps an approved leave of this employee', { leave: o });
}

const note = (type, reason) => (reason ? `${type}: ${reason}` : type);

function create(db, b) {
  return tx(db, () => {
    if (!Number.isInteger(b.employee_id) || !db.prepare('SELECT 1 FROM employees WHERE id = ? AND deleted_at IS NULL').get(b.employee_id)) throw bad('employee_id: unknown employee');
    const type = cleanType(db, b.type);
    const from = date(b.from_date, 'from_date'), to = date(b.to_date, 'to_date');
    if (to < from) throw bad('to_date cannot be before from_date');
    const reason = cleanReason(b.reason);
    checkOverlap(db, b.employee_id, from, to);
    const t = now();
    const r = db.prepare(`INSERT INTO leaves (employee_id, type, from_date, to_date, reason, status, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, 'approved', ?, ?)`).run(b.employee_id, type, from, to, reason, t, t);
    events.add(db, b.employee_id, 'leave_added', from, to, from, note(type, reason));
    return getRow(db, r.lastInsertRowid);
  });
}

function update(db, id, b) {
  return tx(db, () => {
    const row = getRow(db, id);
    const type = b.type === undefined ? row.type : cleanType(db, b.type);
    const from = b.from_date === undefined ? row.from_date : date(b.from_date, 'from_date');
    const to = b.to_date === undefined ? row.to_date : date(b.to_date, 'to_date');
    if (to < from) throw bad('to_date cannot be before from_date');
    const reason = b.reason === undefined ? row.reason : cleanReason(b.reason);
    if (row.status === 'approved') checkOverlap(db, row.employee_id, from, to, row.id);
    db.prepare('UPDATE leaves SET type = ?, from_date = ?, to_date = ?, reason = ?, updated_at = ? WHERE id = ?').run(type, from, to, reason, now(), row.id);
    return getRow(db, row.id);
  });
}

function setStatus(db, id, status) {
  return tx(db, () => {
    const row = getRow(db, id);
    if (row.status === status) return row;
    if (status === 'approved') checkOverlap(db, row.employee_id, row.from_date, row.to_date, row.id);
    db.prepare('UPDATE leaves SET status = ?, updated_at = ? WHERE id = ?').run(status, now(), row.id);
    // The event list has no "restored leave" type, so a restore is a new leave_added.
    if (status === 'cancelled') events.add(db, row.employee_id, 'leave_cancelled', row.from_date, row.to_date, today(), note(row.type, row.reason));
    else events.add(db, row.employee_id, 'leave_added', row.from_date, row.to_date, row.from_date, 'restored: ' + note(row.type, row.reason));
    return getRow(db, row.id);
  });
}

const onLeave = (db, employeeId, D) => !!db.prepare(
  "SELECT 1 FROM leaves WHERE employee_id = ? AND status = 'approved' AND from_date <= ? AND to_date >= ?").get(employeeId, D, D);

const onLeaveIds = (db, D) => new Set(db.prepare(
  "SELECT DISTINCT employee_id FROM leaves WHERE status = 'approved' AND from_date <= ? AND to_date >= ?").all(D, D).map(r => r.employee_id));

const JOIN = 'SELECT l.*, w.name AS employee_name, w.staff_id AS employee_staff_id FROM leaves l JOIN employees w ON w.id = l.employee_id';

// days / working_days count the part of each leave that falls inside from..to (the whole leave without a range).
function list(db, qs) {
  const where = [], params = [];
  if (qs.get('employee_id') !== null) {
    if (!/^\d+$/.test(qs.get('employee_id'))) throw bad('employee_id must be a number');
    where.push('l.employee_id = ?'); params.push(Number(qs.get('employee_id')));
  }
  const from = qs.get('from'), to = qs.get('to');
  if (from !== null) { date(from, 'from'); where.push('l.to_date >= ?'); params.push(from); }
  if (to !== null) { date(to, 'to'); where.push('l.from_date <= ?'); params.push(to); }
  const status = qs.get('status');
  if (status !== null) {
    if (status !== 'approved' && status !== 'cancelled') throw bad('status must be approved or cancelled');
    where.push('l.status = ?'); params.push(status);
  }
  const rows = db.prepare(`${JOIN}${where.length ? ' WHERE ' + where.join(' AND ') : ''} ORDER BY l.from_date, l.id`).all(...params);
  const cal = calendar.load(db);
  return rows.map((l) => {
    const lo = from !== null && from > l.from_date ? from : l.from_date;
    const hi = to !== null && to < l.to_date ? to : l.to_date;
    let days = 0, working_days = 0;
    for (let d = lo; d <= hi; d = addDays(d, 1)) { days++; if (!cal.off(d)) working_days++; }
    return { ...l, days, working_days };
  });
}

// Approved leaves ending from base to base + days; the employee returns the day after to_date.
function returning(db, base, days) {
  return db.prepare(`${JOIN} WHERE l.status = 'approved' AND w.deleted_at IS NULL AND l.to_date >= ? AND l.to_date <= ? ORDER BY l.to_date, l.id`)
    .all(base, addDays(base, days)).map(l => ({ ...l, return_date: addDays(l.to_date, 1) }));
}

function returningSoon(db, qs) {
  const raw = qs.get('days');
  if (raw !== null && (!/^\d+$/.test(raw) || Number(raw) > 365)) throw bad('days must be a whole number from 0 to 365');
  return returning(db, today(), raw === null ? 7 : Number(raw));
}

module.exports = { create, update, setStatus, onLeave, onLeaveIds, list, returning, returningSoon };
