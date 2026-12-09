'use strict';
// Planned changes: move an employee to another site, or change their status, from a later date.
// A plan dated today or earlier is applied at once; later ones are applied by applyDue on the first request on or after
// their date. Leave needs no plan (a leave is already dated) and neither does a last working day (an offboarded
// employee counts as working until that date).
const { httpError, isDate } = require('./validate');
const { today } = require('./dates');
const { tx } = require('./db');
const records = require('./records');

const bad = (m) => httpError(400, 'invalid_value', m);
const now = () => new Date().toISOString();

function getRow(db, id) {
  const r = /^\d+$/.test(String(id)) && db.prepare('SELECT * FROM plans WHERE id = ?').get(Number(id));
  if (!r) throw httpError(404, 'not_found', 'Plan not found');
  return r;
}

function employee(db, id) {
  const e = /^\d+$/.test(String(id)) && db.prepare('SELECT * FROM employees WHERE id = ? AND deleted_at IS NULL').get(Number(id));
  if (!e) throw httpError(404, 'not_found', 'Employee not found');
  return e;
}

// Upcoming plans of one employee, soonest first.
function list(db, employeeId) {
  employee(db, employeeId);
  return { items: db.prepare('SELECT * FROM plans WHERE employee_id = ? AND result IS NULL ORDER BY date, id').all(Number(employeeId)) };
}

function apply(db, plan) {
  const set = plan.kind === 'site' ? { site_id: Number(plan.value) } : { status: plan.value };
  records.update(db, 'employee', plan.employee_id, { ...set, effective_date: plan.date, note: plan.note || 'Planned change' });
}

function create(db, employeeId, b, userId) {
  return tx(db, () => {
    const e = employee(db, employeeId);
    if (b.kind !== 'site' && b.kind !== 'status') throw bad('kind must be site or status');
    if (!isDate(b.date)) throw bad('date must be a date as YYYY-MM-DD');
    if (b.note !== undefined && b.note !== null && (typeof b.note !== 'string' || b.note.length > 500)) throw bad('note: text up to 500 characters');
    let value;
    if (b.kind === 'site') {
      if (!Number.isInteger(b.value) || !db.prepare('SELECT 1 FROM sites WHERE id = ? AND deleted_at IS NULL').get(b.value)) throw bad('value: unknown site');
      if (b.value === e.site_id) throw bad('The employee is already at this site');
      value = String(b.value);
    } else {
      const s = typeof b.value === 'string' && db.prepare('SELECT "group" FROM statuses WHERE value = ? AND archived_at IS NULL').get(b.value);
      if (!s) throw bad('value: unknown status');
      if (s.group === 'offboarded') throw bad('Use a last working day to offboard an employee');
      if (b.value === e.status) throw bad('The employee already has this status');
      value = b.value;
    }
    if (db.prepare('SELECT 1 FROM plans WHERE employee_id = ? AND kind = ? AND date = ? AND result IS NULL').get(e.id, b.kind, b.date)) {
      throw httpError(409, 'plan_exists', `A ${b.kind === 'site' ? 'site move' : 'status change'} is already planned for that day`);
    }
    const r = db.prepare('INSERT INTO plans (employee_id, kind, value, date, note, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(e.id, b.kind, value, b.date, b.note || null, userId ?? null, now());
    const plan = getRow(db, r.lastInsertRowid);
    if (plan.date <= today()) {
      apply(db, plan); // today or a past date: change it now, like an edit
      db.prepare("UPDATE plans SET result = 'done', result_at = ? WHERE id = ?").run(now(), plan.id);
    }
    return getRow(db, plan.id);
  });
}

function cancel(db, id) {
  return tx(db, () => {
    const p = getRow(db, id);
    if (p.result !== null) throw httpError(409, 'plan_closed', 'This plan already happened or was cancelled');
    db.prepare("UPDATE plans SET result = 'cancelled', result_at = ? WHERE id = ?").run(now(), p.id);
    return getRow(db, p.id);
  });
}

// Undo of a cancel: the plan comes back while its date is still ahead.
function restore(db, id) {
  return tx(db, () => {
    const p = getRow(db, id);
    if (p.result !== 'cancelled') throw httpError(409, 'plan_closed', 'Only a cancelled plan can come back');
    db.prepare('UPDATE plans SET result = NULL, result_at = NULL WHERE id = ?').run(p.id);
    return getRow(db, p.id);
  });
}

// Applies every plan whose date has come. A plan that can no longer apply (site deleted, status archived, employee
// deleted) is closed as failed with the reason, so it never blocks the others or every later request.
function applyDue(db) {
  const due = db.prepare('SELECT * FROM plans WHERE result IS NULL AND date <= ? ORDER BY date, id').all(today());
  for (const p of due) {
    try {
      tx(db, () => { apply(db, p); db.prepare("UPDATE plans SET result = 'done', result_at = ? WHERE id = ?").run(now(), p.id); });
    } catch (e) {
      if (!e.status) throw e;
      db.prepare('UPDATE plans SET result = ?, result_at = ? WHERE id = ?').run(`failed: ${e.message}`.slice(0, 300), now(), p.id);
    }
  }
  return due.length;
}

module.exports = { list, create, cancel, restore, applyDue };
