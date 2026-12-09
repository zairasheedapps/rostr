'use strict';
const { day, addDays } = require('./dates');
const calendar = require('./calendar');
const leaves = require('./leaves');
const manpower = require('./manpower');
const { workingOn, openSlots } = require('./working');
const { expiring } = require('./reminders');

const NONE = 'unassigned'; // key for employees with no value in that field
function tally(rows, pick) {
  const out = {};
  for (const r of rows) { const k = pick(r) ?? NONE; out[k] = (out[k] || 0) + 1; }
  return out;
}
const count = (db, sql, ...p) => db.prepare(sql).get(...p).n;

function dashboard(db, qs) {
  const D = day(qs.get('date'));
  const working = workingOn(db, D);
  const onLeave = leaves.onLeaveIds(db, D);
  const sites = new Map(db.prepare('SELECT id, name FROM sites').all().map(s => [s.id, s.name]));

  // total: live employees not offboarded, plus offboarded ones still inside their last working date
  const total = db.prepare(`SELECT w.* FROM employees w LEFT JOIN statuses s ON s.value = w.status WHERE w.deleted_at IS NULL
    AND (s."group" IS NOT 'offboarded' OR w.id IN (${working.map(() => '?').join(',') || 'NULL'}))`).all(...working.map(w => w.id));

  const expected = calendar.isOffDay(db, D) ? [] : working.filter(w => !onLeave.has(w.id));
  const recs = new Map(db.prepare('SELECT employee_id, status FROM attendance WHERE date = ?').all(D).map(r => [r.employee_id, r.status]));
  const present = expected.filter(w => recs.get(w.id) === 'present').length;
  const absent = expected.filter(w => recs.get(w.id) === 'absent').length;

  const slots = openSlots(db, D);
  const mp = manpower.compute(db, D).total;
  const rate = db.prepare(`SELECT COALESCE(SUM(a.status = 'present'), 0) AS p, COUNT(*) AS n FROM attendance a
    JOIN employees w ON w.id = a.employee_id WHERE w.deleted_at IS NULL AND a.date BETWEEN ? AND ?`).get(addDays(D, -30), addDays(D, -1));
  // 30 days up to and including D
  const from30 = addDays(D, -29);

  return {
    date: D,
    total: total.length,
    expected: expected.length, present, absent, unmarked: expected.length - present - absent,
    on_leave: count(db, `SELECT COUNT(DISTINCT l.employee_id) AS n FROM leaves l JOIN employees w ON w.id = l.employee_id
      WHERE w.deleted_at IS NULL AND l.status = 'approved' AND l.from_date <= ? AND l.to_date >= ?`, D, D),
    by_status: tally(total, w => w.status),
    by_site: tally(total, w => sites.get(w.site_id)),
    by_position: tally(total, w => w.position),
    by_vendor: tally(total, w => w.vendor),
    by_shift: tally(total, w => w.shift),
    manpower: { required: mp.required, roster: mp.roster, shortage: mp.shortage, to_be_filled: mp.to_be_filled, to_be_added: mp.to_be_added, excess: mp.excess },
    open_slots: { count: slots.length, older_than_30: slots.filter(s => s.days_vacant > 30).length },
    returning_soon: leaves.returning(db, D, 7).length,
    expiring: expiring(db, D), // date fields with a reminder: due soon or already past
    attendance_rate_30d: rate.n ? rate.p / rate.n : null,
    new_hires_30d: count(db, 'SELECT COUNT(*) AS n FROM employees WHERE deleted_at IS NULL AND joining_date BETWEEN ? AND ?', from30, D),
    left_30d: count(db, `SELECT COUNT(*) AS n FROM employees w WHERE w.deleted_at IS NULL AND (w.last_working_date BETWEEN ? AND ?
      OR EXISTS (SELECT 1 FROM events e JOIN statuses s ON s.value = e.to_value WHERE e.employee_id = w.id AND e.type = 'status'
        AND s."group" = 'offboarded' AND e.effective_date BETWEEN ? AND ?))`, from30, D, from30, D),
  };
}

module.exports = { dashboard };
