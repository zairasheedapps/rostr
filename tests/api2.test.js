'use strict';
process.env.ROSTR_TODAY = '2026-03-10';
const h = require('./helpers');
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { start } = require('../server/main');

let srv, app, db, port;
before(async () => { ({ server: srv, app, port } = await start({ port: 0, dir: h.newDir() })); db = app.db; await h.setup(port); });
after(() => { srv.closeAllConnections(); srv.close(); app.close(); h.cleanup(); });

const req = (m, u, b, hd) => h.call(port, m, u, b, hd);
const ok = async (m, u, b, status) => {
  const r = await req(m, u, b);
  assert.equal(r.status, status, `${m} ${u} -> ${r.status} ${JSON.stringify(r.json)}`);
  return r.json;
};

test('API smoke: every phase 2 route', async () => {
  // settings, holidays, calendar
  assert.deepEqual(await ok('GET', '/api/settings/calendar', undefined, 200), { weekly_off_days: [] });
  assert.deepEqual(await ok('PUT', '/api/settings/calendar', { weekly_off_days: [5] }, 200), { weekly_off_days: [5] });
  await ok('PUT', '/api/settings/calendar', { weekly_off_days: [9] }, 400);
  const hol = await ok('POST', '/api/holidays', { date: '2026-03-11', name: 'Day' }, 201);
  await ok('POST', '/api/holidays', { date: '2026-03-11', name: 'Day' }, 409);
  assert.equal((await ok('GET', '/api/holidays?year=2026', undefined, 200)).length, 1);
  const cal = await ok('GET', '/api/calendar?from=2026-03-10&to=2026-03-13', undefined, 200);
  assert.deepEqual(cal.map(x => x.off), [false, true, false, true]);
  await ok('GET', '/api/calendar?from=2026-03-10', undefined, 400);
  await ok('DELETE', `/api/holidays/${hol.id}`, undefined, 200);
  await ok('DELETE', `/api/holidays/${hol.id}`, undefined, 404);

  // shift meta, positions
  const shift = await ok('POST', '/api/lists/shifts', { value: 'Night', meta: { start: '22:00', end: '06:00' } }, 201);
  assert.equal(shift.meta.end, '06:00');
  await ok('PATCH', `/api/lists/shifts/${shift.id}`, { meta: { start: 'late' } }, 400);
  await ok('POST', '/api/lists/positions', { value: 'Welder' }, 201);
  assert.equal((await ok('GET', '/api/lists/leave_types', undefined, 200)).length, 5);

  // employees with lifecycle
  const site = await ok('POST', '/api/site', { name: 'Yard' }, 201);
  const w1 = await ok('POST', '/api/employee', { staff_id: 'EMP100', name: 'Ali Hassan', site_id: site.id, position: 'Welder', joining_date: '2026-01-01' }, 201);
  assert.equal(w1.status_since, '2026-01-01');
  assert.deepEqual(w1.replaced_by, []);
  await ok('PATCH', `/api/employee/${w1.id}`, { status: 'resigned', last_working_date: '2026-03-01', effective_date: '2026-03-01', note: 'left' }, 200);
  await ok('PATCH', `/api/employee/${w1.id}`, { status: 'active', effective_date: '2026-12-01' }, 400);
  const ev = await ok('GET', `/api/employees/${w1.id}/events`, undefined, 200);
  assert.deepEqual(ev.map(e => e.type), ['status', 'created']);
  assert.equal(ev[0].note, 'left');
  await ok('GET', '/api/employee/9999/events', undefined, 404);
  const slots = await ok('GET', '/api/employees/open-slots', undefined, 200);
  assert.deepEqual(slots.map(s => [s.employee.id, s.days_vacant]), [[w1.id, 9]]);
  const w2 = await ok('POST', '/api/employee', { staff_id: 'EMP101', name: 'Bilal Khan', site_id: site.id, position: 'Welder', replaces_id: w1.id, replacement_type: 'permanent' }, 201);
  assert.deepEqual((await ok('GET', `/api/employee/${w1.id}`, undefined, 200)).replaced_by.map(r => r.id), [w2.id]);
  assert.equal((await ok('GET', '/api/employees/open-slots', undefined, 200)).length, 0);
  await ok('PATCH', `/api/employee/${w2.id}`, { replaces_id: w2.id }, 400);

  // leave
  const lv = await ok('POST', '/api/leaves', { employee_id: w2.id, type: 'Annual', from_date: '2026-03-10', to_date: '2026-03-12', reason: 'trip' }, 201);
  const clash = await req('POST', '/api/leaves', { employee_id: w2.id, type: 'Sick', from_date: '2026-03-12', to_date: '2026-03-13' });
  assert.deepEqual([clash.status, clash.json.code, clash.json.leave.id], [409, 'leave_overlap', lv.id]);
  const list = await ok('GET', `/api/leaves?employee_id=${w2.id}&from=2026-03-01&to=2026-03-31&status=approved`, undefined, 200);
  assert.deepEqual([list.length, list[0].days, list[0].working_days], [1, 3, 3]); // Tue..Thu: no off days (the holiday was deleted, Friday is the weekly day)
  await ok('PATCH', `/api/leaves/${lv.id}`, { reason: 'longer trip' }, 200);
  assert.equal((await ok('GET', '/api/leaves/returning?days=7', undefined, 200)).length, 1);
  await ok('POST', `/api/leaves/${lv.id}/cancel`, undefined, 200);
  assert.equal((await ok('GET', '/api/leaves/returning', undefined, 200)).length, 0);
  await ok('POST', `/api/leaves/${lv.id}/restore`, undefined, 200);
  await ok('POST', '/api/leaves/9999/cancel', undefined, 404);

  // daily log
  const log = await ok('GET', '/api/daily-log?date=2026-03-09', undefined, 200);
  assert.deepEqual(log.rows.map(r => [r.employee.staff_id, r.state]), [['EMP101', 'unmarked']]); // EMP100 left on 03-01
  await ok('GET', '/api/daily-log?date=2026-03-11', undefined, 400);
  const posted = await ok('POST', '/api/daily-log', { date: '2026-03-09', absent: [{ employee_id: w2.id, remark: 'sick' }], present_rest: true }, 200);
  assert.deepEqual(posted, { present: 0, absent: 1, leave: 0, unchanged: 0 });
  await ok('PATCH', `/api/attendance/${w2.id}/2026-03-09`, { status: 'present' }, 200);
  await ok('PATCH', `/api/attendance/${w2.id}/2026-03-10`, { status: 'present' }, 400); // on leave
  assert.equal((await ok('DELETE', `/api/attendance/${w2.id}/2026-03-09`, undefined, 200)).status, 'present');
  await ok('DELETE', `/api/attendance/${w2.id}/2026-03-09`, undefined, 404);
  const m = await ok('POST', '/api/daily-log/match', { date: '2026-03-09', text: 'bilal - late\nnobody here' }, 200);
  assert.deepEqual([m.matched.length, m.not_found], [1, ['nobody here']]);

  // requirements, manpower, dashboard
  const rq = await ok('POST', '/api/requirements', { site_id: site.id, position: 'Welder', required: 3 }, 201);
  await ok('POST', '/api/requirements', { site_id: site.id, position: 'Welder', required: 4 }, 201); // upsert
  assert.equal((await ok('GET', `/api/requirements?site_id=${site.id}`, undefined, 200)).length, 1);
  await ok('PATCH', `/api/requirements/${rq.id}`, { notes: 'two shifts' }, 200);
  await ok('PATCH', `/api/requirements/${rq.id}`, { required: 'x' }, 400);
  const mp = await ok('GET', '/api/manpower?date=2026-03-10', undefined, 200);
  // Yard/Welder: required 4; working on 03-10: w2 only (w1 left 03-01) -> roster 1; shortage 3; vacant 0 (w1 is replaced) -> to_be_added 3.
  assert.deepEqual([mp.rows[0].required, mp.rows[0].roster, mp.rows[0].shortage, mp.rows[0].to_be_added], [4, 1, 3, 3]);
  assert.deepEqual(await ok('GET', `/api/manpower/check?site_id=${site.id}&position=Welder`, undefined, 200), { required: 4, roster: 1, full: false, has_requirement: true });
  await ok('GET', '/api/manpower/check', undefined, 400);
  const dash = await ok('GET', '/api/dashboard', undefined, 200);
  assert.deepEqual([dash.date, dash.total, dash.on_leave, dash.expected], ['2026-03-10', 1, 1, 0]); // w2 is on leave, w1 offboarded
  await ok('GET', '/api/dashboard?date=2026-03-11', undefined, 400);
  assert.equal((await ok('DELETE', `/api/requirements/${rq.id}`, undefined, 200)).required, 4);
  await ok('DELETE', `/api/requirements/${rq.id}`, undefined, 404);
});

test('guard also covers PUT: a foreign Origin is refused', async () => {
  const r = await req('PUT', '/api/settings/calendar', { weekly_off_days: [] }, { origin: 'http://evil.example' });
  assert.equal(r.status, 403);
});
