'use strict';
// Fixed scenario for the manpower and dashboard tests. "Today" is 2026-03-10 (a Tuesday); weekly off day = Friday.
// Build it with ROSTR_TODAY = '2026-03-10' already set.
const records = require('../server/records');
const lists = require('../server/lists');
const leaves = require('../server/leaves');
const calendar = require('../server/calendar');
const manpower = require('../server/manpower');

function build(db) {
  for (const v of ['Welder', 'Rigger']) lists.addValue(db, 'positions', { value: v });
  for (const v of ['Day', 'Night']) lists.addValue(db, 'shifts', { value: v });
  lists.addValue(db, 'vendors', { value: 'V1' });
  lists.addStatus(db, { label: 'Training', group: 'working' });
  calendar.setCalendar(db, { weekly_off_days: [5] });
  const A = records.create(db, 'site', { name: 'Alpha' }).id;
  const B = records.create(db, 'site', { name: 'Beta' }).id;
  const W = {};
  const mk = (n, x) => { W[n] = records.create(db, 'employee', { staff_id: 'W' + n, name: 'Employee ' + n, ...x }).id; };
  const AW = { site_id: A, position: 'Welder' }, AR = { site_id: A, position: 'Rigger' };
  const BW = { site_id: B, position: 'Welder' }, BR = { site_id: B, position: 'Rigger' };
  mk(1, { ...AW, joining_date: '2026-01-01', vendor: 'V1', shift: 'Day' });
  mk(2, { ...AW, vendor: 'V1', shift: 'Night' });
  mk(3, { ...AW, joining_date: '2026-03-11' });
  mk(4, { ...AW, status: 'resigned', last_working_date: '2026-03-09' });
  mk(5, { ...AW, status: 'resigned', last_working_date: '2026-03-10' });
  mk(6, { ...AW, status: 'resigned', last_working_date: '2026-02-01' });
  mk(7, { ...AW, joining_date: '2026-02-15', shift: 'Day', replaces_id: W[6], replacement_type: 'permanent' });
  mk(8, { ...AR, shift: 'Day' });
  mk(9, { ...AR, status: 'inactive' });
  mk(10, { ...BW, joining_date: '2026-02-09', vendor: 'V1' });
  mk(11, { ...BW, status: 'offboarded', last_working_date: '2026-01-15', no_replacement_needed: true });
  mk(12, { ...BW, status: 'resigned', last_working_date: '2025-12-01' });
  mk(13, { ...BR, joining_date: '2026-02-08' });
  mk(14, { ...BR });
  mk(15, { ...BR, status: 'training', joining_date: '2026-03-10' });
  mk(16, {});
  mk(17, { ...AR, last_working_date: '2026-02-20' });
  records.update(db, 'employee', W[17], { status: 'resigned', effective_date: '2026-02-20' });
  mk(18, { ...AR, status: 'resigned', last_working_date: '2026-02-10' });
  mk(19, {});
  records.update(db, 'employee', W[19], { status: 'resigned', effective_date: '2026-03-05' });

  const L = (w, type, from, to) => leaves.create(db, { employee_id: W[w], type, from_date: from, to_date: to });
  L(2, 'Sick', '2026-03-09', '2026-03-11');
  L(14, 'Annual', '2026-03-10', '2026-03-10');
  leaves.setStatus(db, L(1, 'Annual', '2026-03-12', '2026-03-12').id, 'cancelled');
  L(8, 'Annual', '2026-03-18', '2026-03-20');
  L(9, 'Annual', '2026-03-05', '2026-03-09');

  const att = db.prepare("INSERT INTO attendance (employee_id, date, status, source, created_at, updated_at) VALUES (?, ?, ?, 'daily_log', 'x', 'x')");
  for (const [w, d, s] of [[1, '2026-03-10', 'present'], [5, '2026-03-10', 'present'], [7, '2026-03-10', 'absent'], [8, '2026-03-10', 'present'],
    [10, '2026-03-10', 'absent'], [2, '2026-03-10', 'present'], [1, '2026-03-09', 'present'], [1, '2026-03-05', 'present'],
    [7, '2026-03-09', 'absent'], [8, '2026-02-08', 'present'], [8, '2026-02-07', 'absent'], [10, '2026-03-09', 'present']]) att.run(W[w], d, s);

  for (const [s, p, n] of [[A, 'Welder', 7], [A, 'Rigger', 2], [B, 'Welder', 3], [B, 'Rigger', 1]]) manpower.upsertRequirement(db, { site_id: s, position: p, required: n });
  return { W, A, B };
}

module.exports = { build };
