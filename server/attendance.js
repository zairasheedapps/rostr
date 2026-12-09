'use strict';
// Daily log: a day is present or absent, set by a manager. Leave comes from the leaves table, never from here.
const { httpError, isDate } = require('./validate');
const { day, today } = require('./dates');
const { tx } = require('./db');
const calendar = require('./calendar');
const leaves = require('./leaves');
const { workingOn } = require('./working');
const { matchLines } = require('./match');

const bad = (m, code = 'invalid_value') => httpError(400, code, m);
const now = () => new Date().toISOString();
const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

function cleanRemark(v) {
  if (v === undefined || v === null || v === '') return null;
  if (typeof v !== 'string' || v.length > 500) throw bad('remark: text up to 500 characters');
  return v;
}

const getRec = (db, employeeId, D) => db.prepare('SELECT * FROM attendance WHERE employee_id = ? AND date = ?').get(employeeId, D);

// Every employee working on D plus every live employee with a record on D, sorted site, position, name.
function rowsFor(db, D) {
  const byId = new Map(workingOn(db, D).map(w => [w.id, w]));
  const recs = new Map(db.prepare('SELECT * FROM attendance WHERE date = ?').all(D).map(r => [r.employee_id, r]));
  const extra = db.prepare(`SELECT w.id, w.staff_id, w.name, w.site_id, w.position, w.shift, w.photo_at FROM employees w
    JOIN attendance a ON a.employee_id = w.id WHERE a.date = ? AND w.deleted_at IS NULL`).all(D);
  for (const w of extra) if (!byId.has(w.id)) byId.set(w.id, w);
  const sites = new Map(db.prepare('SELECT id, name FROM sites').all().map(s => [s.id, s.name]));
  const onLeave = leaves.onLeaveIds(db, D);
  return [...byId.values()].map((w) => {
    const rec = recs.get(w.id);
    return {
      employee: { id: w.id, staff_id: w.staff_id, name: w.name, site_id: w.site_id, position: w.position, shift: w.shift, photo_at: w.photo_at || null },
      state: onLeave.has(w.id) ? 'leave' : rec ? rec.status : 'unmarked',
      status: rec ? rec.status : null, remark: rec ? rec.remark : null, source: rec ? rec.source : null,
      _site: sites.get(w.site_id) || '',
    };
  }).sort((a, b) => cmp(a._site, b._site) || cmp(a.employee.position || '', b.employee.position || '') || cmp(a.employee.name, b.employee.name))
    .map(({ _site, ...r }) => r);
}

function dailyLog(db, qs) {
  const D = day(qs.get('date'));
  const cal = calendar.load(db);
  const h = cal.holidayName(D);
  return { date: D, off: cal.off(D), ...(h ? { holiday_name: h } : {}), rows: rowsFor(db, D) };
}

function getEmployee(db, id) {
  const w = Number.isInteger(id) && db.prepare('SELECT * FROM employees WHERE id = ? AND deleted_at IS NULL').get(id);
  if (!w) throw bad('employee_id: unknown employee');
  return w;
}

// Nobody is marked before they joined or after their last working day.
function checkWindow(w, D) {
  if (w.joining_date && D < w.joining_date) throw bad('date is before the joining date', 'before_joining');
  if (w.last_working_date && D > w.last_working_date) throw bad('date is after the last working date', 'after_last_working_date');
}

function save(db, employeeId, D, status, remark, source) {
  const t = now();
  db.prepare(`INSERT INTO attendance (employee_id, date, status, remark, source, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(employee_id, date) DO UPDATE SET status = excluded.status, remark = excluded.remark, updated_at = excluded.updated_at`)
    .run(employeeId, D, status, remark, source, t, t);
}

function post(db, b) {
  const D = day(b.date);
  const list = b.absent === undefined ? [] : b.absent;
  if (!Array.isArray(list)) throw bad('absent must be a list');
  const absent = new Map(); // an employee listed twice: the last entry wins
  for (const a of list) {
    if (a === null || typeof a !== 'object') throw bad('absent items must be objects');
    absent.set(a.employee_id, cleanRemark(a.remark));
  }
  return tx(db, () => {
    const onLeave = leaves.onLeaveIds(db, D);
    const counts = { present: 0, absent: 0, leave: 0, unchanged: 0 };
    for (const [wid, remark] of absent) {
      checkWindow(getEmployee(db, wid), D);
      if (onLeave.has(wid)) { counts.leave++; continue; } // employees on leave are never written to
      save(db, wid, D, 'absent', remark, 'daily_log'); // an existing record keeps its source
      counts.absent++;
    }
    if (b.present_rest === true && (!calendar.isOffDay(db, D) || b.include_off_day === true)) {
      for (const w of workingOn(db, D)) {
        if (absent.has(w.id)) continue;
        if (onLeave.has(w.id)) { counts.leave++; continue; }
        const rec = getRec(db, w.id, D);
        if (rec && (rec.source === 'manual' || b.only_unmarked === true)) { counts.unchanged++; continue; } // only_unmarked: fill the gaps, keep every saved mark
        save(db, w.id, D, 'present', null, 'daily_log');
        counts.present++;
      }
    }
    return counts;
  });
}

function dateParam(v) {
  if (!isDate(v)) throw bad('date must be YYYY-MM-DD');
  return v;
}

function edit(db, employeeId, D, b) {
  dateParam(D);
  if (D > today()) throw bad('date cannot be in the future', 'future_date');
  if (b.status !== 'present' && b.status !== 'absent') throw bad('status must be present or absent');
  const remark = cleanRemark(b.remark);
  return tx(db, () => {
    const w = getEmployee(db, /^\d+$/.test(employeeId) ? Number(employeeId) : NaN);
    checkWindow(w, D);
    if (leaves.onLeave(db, w.id, D)) throw bad('the employee is on approved leave that day', 'on_leave');
    save(db, w.id, D, b.status, remark, 'manual');
    // source is forced to manual on a single edit (the generic upsert keeps an old source)
    db.prepare("UPDATE attendance SET source = 'manual' WHERE employee_id = ? AND date = ?").run(w.id, D);
    return getRec(db, w.id, D);
  });
}

function remove(db, employeeId, D) {
  dateParam(D);
  const rec = /^\d+$/.test(employeeId) && getRec(db, Number(employeeId), D);
  if (!rec) throw httpError(404, 'not_found', 'No attendance record');
  db.prepare('DELETE FROM attendance WHERE id = ?').run(rec.id);
  return rec;
}

function match(db, b) {
  const D = day(b.date);
  if (typeof b.text !== 'string' || b.text.length > 200000) throw bad('text must be text up to 200000 characters');
  return matchLines(rowsFor(db, D), b.text);
}

module.exports = { dailyLog, rowsFor, post, edit, remove, match };
