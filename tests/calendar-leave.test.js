'use strict';
process.env.ROSTR_TODAY = '2026-03-10'; // Tuesday
const h = require('./helpers');
const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const records = require('../server/records');
const calendar = require('../server/calendar');
const leaves = require('../server/leaves');
const events = require('../server/events');
const { today, addDays, diffDays, weekday } = require('../server/dates');
after(h.cleanup);

const qs = (o) => new URLSearchParams(o);
const mk = (db, n) => records.create(db, 'employee', { staff_id: 'S' + n, name: 'Employee ' + n }).id;
const lv = (db, w, from, to, type = 'Annual') => leaves.create(db, { employee_id: w, type, from_date: from, to_date: to });

test('dates: today() follows ROSTR_TODAY; local date otherwise; plain calendar arithmetic', () => {
  assert.equal(today(), '2026-03-10');
  assert.equal(addDays('2026-02-28', 1), '2026-03-01');
  assert.equal(addDays('2026-03-10', -10), '2026-02-28');
  assert.equal(diffDays('2025-12-01', '2026-03-10'), 99);
  assert.equal(weekday('2026-03-13'), 5);
  const saved = process.env.ROSTR_TODAY;
  delete process.env.ROSTR_TODAY;
  const d = new Date();
  assert.equal(today(), `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`);
  process.env.ROSTR_TODAY = 'bad';
  assert.throws(() => today());
  process.env.ROSTR_TODAY = saved;
});

test('calendar: off days from weekly days and holidays; range; holidays CRUD', () => {
  const db = h.newDb();
  assert.deepEqual(calendar.getCalendar(db), { weekly_off_days: [] });
  assert.deepEqual(calendar.setCalendar(db, { weekly_off_days: [5, 0] }), { weekly_off_days: [0, 5] });
  for (const bad of [[7], [-1], [1, 1], ['1'], 'x', [1.5]]) h.throwsHttp(() => calendar.setCalendar(db, { weekly_off_days: bad }), 400);
  const hol = calendar.addHoliday(db, { date: '2026-03-11', name: 'Founding day' });
  h.throwsHttp(() => calendar.addHoliday(db, { date: '2026-03-11', name: 'Again' }), 409);
  h.throwsHttp(() => calendar.addHoliday(db, { date: '2026-02-30', name: 'x' }), 400);
  assert.equal(calendar.isOffDay(db, '2026-03-13'), true); // Friday: weekly
  assert.equal(calendar.isOffDay(db, '2026-03-15'), true); // Sunday: weekly
  assert.equal(calendar.isOffDay(db, '2026-03-11'), true); // holiday
  assert.equal(calendar.isOffDay(db, '2026-03-12'), false);
  const r = calendar.range(db, qs({ from: '2026-03-09', to: '2026-03-13' }));
  assert.deepEqual(r.map(x => x.off), [false, false, true, false, true]);
  assert.equal(r[2].holiday_name, 'Founding day');
  assert.equal('holiday_name' in r[4], false);
  assert.equal(calendar.range(db, qs({ from: '2026-01-01', to: '2026-12-31' })).length, 365);
  assert.equal(calendar.range(db, qs({ from: '2024-01-01', to: '2024-12-31' })).length, 366);
  h.throwsHttp(() => calendar.range(db, qs({ from: '2026-01-01', to: '2027-01-02' })), 400); // 367 days
  h.throwsHttp(() => calendar.range(db, qs({ from: '2026-03-02', to: '2026-03-01' })), 400);
  h.throwsHttp(() => calendar.range(db, qs({ from: '2026-03-02' })), 400);
  calendar.addHoliday(db, { date: '2025-01-01', name: 'Old' });
  assert.deepEqual(calendar.listHolidays(db, qs({ year: '2026' })).map(x => x.date), ['2026-03-11']);
  assert.equal(calendar.listHolidays(db, qs({})).length, 2);
  h.throwsHttp(() => calendar.listHolidays(db, qs({ year: '26' })), 400);
  assert.equal(calendar.removeHoliday(db, hol.id).date, '2026-03-11');
  h.throwsHttp(() => calendar.removeHoliday(db, hol.id), 404);
  assert.equal(calendar.isOffDay(db, '2026-03-11'), false);
  db.close();
});

test('leave: overlap 409, cancel then restore re-checks, edit re-checks, events', () => {
  const db = h.newDb();
  const w = mk(db, 1), other = mk(db, 2);
  const a = lv(db, w, '2026-03-09', '2026-03-15');
  assert.equal(a.status, 'approved');
  const e = h.throwsHttp(() => lv(db, w, '2026-03-15', '2026-03-16'), 409, 'leave_overlap'); // one shared day
  assert.equal(e.extra.leave.id, a.id);
  lv(db, other, '2026-03-15', '2026-03-16'); // another employee is fine
  const adj = lv(db, w, '2026-03-16', '2026-03-17'); // adjacent is fine
  h.throwsHttp(() => lv(db, w, '2026-03-08', '2026-03-09'), 409);
  h.throwsHttp(() => lv(db, w, '2026-03-16', '2026-03-16', 'Sick'), 409);
  h.throwsHttp(() => lv(db, w, '2026-03-20', '2026-03-19'), 400);
  h.throwsHttp(() => lv(db, w, '2026-03-20', '2026-03-21', 'Nope'), 400);
  h.throwsHttp(() => leaves.create(db, { employee_id: 9999, type: 'Annual', from_date: '2026-03-20', to_date: '2026-03-21' }), 400);
  h.throwsHttp(() => leaves.create(db, { employee_id: w, type: 'Annual', from_date: '2026-03-20', to_date: '2026-03-21', reason: 'x'.repeat(501) }), 400);

  leaves.setStatus(db, a.id, 'cancelled');
  assert.equal(leaves.onLeave(db, w, '2026-03-12'), false);
  const b = lv(db, w, '2026-03-14', '2026-03-15'); // the freed days can be taken
  h.throwsHttp(() => leaves.setStatus(db, a.id, 'approved'), 409, 'leave_overlap'); // restore re-checks
  leaves.setStatus(db, b.id, 'cancelled');
  assert.equal(leaves.setStatus(db, a.id, 'approved').status, 'approved');
  assert.equal(leaves.setStatus(db, a.id, 'approved').status, 'approved'); // restoring twice is harmless

  h.throwsHttp(() => leaves.update(db, adj.id, { from_date: '2026-03-15' }), 409);
  assert.equal(leaves.update(db, adj.id, { to_date: '2026-03-18', reason: 'extended' }).to_date, '2026-03-18');
  h.throwsHttp(() => leaves.update(db, adj.id, { to_date: '2026-03-10' }), 400);
  assert.equal(leaves.update(db, adj.id, { type: 'Sick' }).type, 'Sick');
  h.throwsHttp(() => leaves.update(db, 9999, {}), 404);
  assert.deepEqual(events.list(db, w).map(x => x.type).sort(), ['created', 'leave_added', 'leave_added', 'leave_added', 'leave_added', 'leave_cancelled', 'leave_cancelled']);
  db.close();
});

test('leave: onLeave edges (ignores off days); list days and working_days; returning soon', () => {
  const db = h.newDb();
  calendar.setCalendar(db, { weekly_off_days: [5] });
  calendar.addHoliday(db, { date: '2026-03-11', name: 'Holiday' });
  const w = mk(db, 1), w2 = mk(db, 2), w3 = mk(db, 3), w4 = mk(db, 4);
  const a = lv(db, w, '2026-03-09', '2026-03-15'); // Mon..Sun
  assert.deepEqual(['2026-03-08', '2026-03-09', '2026-03-11', '2026-03-13', '2026-03-15', '2026-03-16'].map(d => leaves.onLeave(db, w, d)),
    [false, true, true, true, true, false]); // the holiday and the Friday are still covered
  assert.deepEqual([...leaves.onLeaveIds(db, '2026-03-11')], [w]);

  // 7 days; off: Wed 03-11 (holiday) and Fri 03-13 -> 5 working days
  const full = leaves.list(db, qs({ employee_id: String(w) }))[0];
  assert.deepEqual([full.id, full.days, full.working_days, full.employee_name], [a.id, 7, 5, 'Employee 1']);
  // range 03-10..03-12 = 3 days, off: 03-11 -> 2 working
  const part = leaves.list(db, qs({ from: '2026-03-10', to: '2026-03-12' }))[0];
  assert.deepEqual([part.days, part.working_days], [3, 2]);
  assert.equal(leaves.list(db, qs({ from: '2026-03-16' })).length, 0); // ends before the range
  assert.equal(leaves.list(db, qs({ to: '2026-03-08' })).length, 0);
  assert.equal(leaves.list(db, qs({ status: 'cancelled' })).length, 0);
  h.throwsHttp(() => leaves.list(db, qs({ status: 'pending' })), 400);
  h.throwsHttp(() => leaves.list(db, qs({ from: 'x' })), 400);

  // returning soon: today 03-10, 7 days -> to_date 03-10..03-17
  lv(db, w2, '2026-03-05', '2026-03-09'); // ended yesterday: no
  lv(db, w2, '2026-03-10', '2026-03-10'); // ends today: yes
  lv(db, w3, '2026-03-12', '2026-03-17'); // last day inside: yes
  lv(db, w4, '2026-03-12', '2026-03-18'); // one day too late: no
  const cancelled = lv(db, w4, '2026-03-01', '2026-03-02');
  leaves.setStatus(db, cancelled.id, 'cancelled');
  const r = leaves.returningSoon(db, qs({}));
  assert.deepEqual(r.map(x => [x.employee_id, x.to_date, x.return_date]), [[w2, '2026-03-10', '2026-03-11'], [w, '2026-03-15', '2026-03-16'], [w3, '2026-03-17', '2026-03-18']]);
  assert.equal(leaves.returningSoon(db, qs({ days: '0' })).length, 1);
  assert.equal(leaves.returningSoon(db, qs({ days: '8' })).length, 4);
  h.throwsHttp(() => leaves.returningSoon(db, qs({ days: '-1' })), 400);
  db.close();
});
