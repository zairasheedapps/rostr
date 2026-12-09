'use strict';
process.env.ROSTR_TODAY = '2026-03-10'; // Tuesday; Friday 03-06 and 03-13 are off days
const h = require('./helpers');
const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const records = require('../server/records');
const lists = require('../server/lists');
const calendar = require('../server/calendar');
const leaves = require('../server/leaves');
const att = require('../server/attendance');
const { matchLines } = require('../server/match');
after(h.cleanup);

const qs = (o) => new URLSearchParams(o);
const D = '2026-03-10';

function setup() {
  const db = h.newDb();
  lists.addValue(db, 'positions', { value: 'Welder' });
  lists.addValue(db, 'positions', { value: 'Rigger' });
  calendar.setCalendar(db, { weekly_off_days: [5] });
  const A = records.create(db, 'site', { name: 'Alpha' }).id, B = records.create(db, 'site', { name: 'Beta' }).id;
  const P = {};
  const mk = (k, name, x) => { P[k] = records.create(db, 'employee', { staff_id: k, name, ...x }).id; };
  mk('P1', 'Ali Hassan', { site_id: A, position: 'Welder' });
  mk('P2', 'Bilal Khan', { site_id: A, position: 'Welder' });
  mk('P3', 'Carlos Diaz', { site_id: A, position: 'Rigger' });
  mk('P4', 'Dmitri Petrov', { site_id: B, position: 'Rigger' }); // on leave on D
  mk('P5', 'Egor Ivanov', { site_id: B, position: 'Welder', status: 'resigned', last_working_date: D }); // last day is D
  mk('P6', 'Farid Noor', { site_id: B, status: 'resigned', last_working_date: '2026-03-09' }); // gone before D
  mk('P7', 'Gita Rao', { site_id: B, joining_date: '2026-03-11' }); // joins after D
  leaves.create(db, { employee_id: P.P4, type: 'Sick', from_date: '2026-03-09', to_date: '2026-03-11' });
  return { db, P };
}
const recs = (db, d = D) => db.prepare('SELECT w.staff_id s, a.status, a.remark, a.source FROM attendance a JOIN employees w ON w.id = a.employee_id WHERE a.date = ? ORDER BY w.staff_id').all(d).map(r => ({ ...r }));

test('daily log: rows are working employees, sorted site/position/name, with states', () => {
  const { db, P } = setup();
  const r = att.dailyLog(db, qs({ date: D }));
  assert.equal(r.off, false);
  assert.deepEqual(r.rows.map(x => [x.employee.staff_id, x.state]), [['P3', 'unmarked'], ['P1', 'unmarked'], ['P2', 'unmarked'], ['P4', 'leave'], ['P5', 'unmarked']]);
  // a leave row with a record keeps the record's status; a record on a non-working employee still shows
  db.prepare("INSERT INTO attendance (employee_id, date, status, source, created_at, updated_at) VALUES (?, ?, 'present', 'manual', 'x', 'x')").run(P.P4, D);
  db.prepare("INSERT INTO attendance (employee_id, date, status, remark, source, created_at, updated_at) VALUES (?, ?, 'absent', 'left early', 'manual', 'x', 'x')").run(P.P6, D);
  const r2 = att.dailyLog(db, qs({ date: D }));
  const row = (s) => r2.rows.find(x => x.employee.staff_id === s);
  assert.deepEqual([row('P4').state, row('P4').status], ['leave', 'present']);
  assert.deepEqual([row('P6').state, row('P6').remark], ['absent', 'left early']);
  assert.equal(r2.rows.length, 6);
  assert.equal(att.dailyLog(db, qs({})).date, D); // default is today
  h.throwsHttp(() => att.dailyLog(db, qs({ date: '2026-03-11' })), 400, 'future_date');
  h.throwsHttp(() => att.dailyLog(db, qs({ date: 'x' })), 400);
  calendar.addHoliday(db, { date: '2026-03-09', name: 'Rest day' });
  const hol = att.dailyLog(db, qs({ date: '2026-03-09' }));
  assert.deepEqual([hol.off, hol.holiday_name], [true, 'Rest day']);
  db.close();
});

test('daily log post: absents, rest present, leave never written, idempotent, re-post flips', () => {
  const { db, P } = setup();
  // Working on D and not on leave: P1 P2 P3 P5 (P4 on leave). P2 is absent -> present P1 P3 P5 = 3.
  const c1 = att.post(db, { date: D, absent: [{ employee_id: P.P2, remark: 'sick' }], present_rest: true });
  assert.deepEqual(c1, { present: 3, absent: 1, leave: 1, unchanged: 0 });
  const snap = recs(db);
  assert.deepEqual(snap, [
    { s: 'P1', status: 'present', remark: null, source: 'daily_log' }, { s: 'P2', status: 'absent', remark: 'sick', source: 'daily_log' },
    { s: 'P3', status: 'present', remark: null, source: 'daily_log' }, { s: 'P5', status: 'present', remark: null, source: 'daily_log' }]);
  // posted twice: same counts, same records
  assert.deepEqual(att.post(db, { date: D, absent: [{ employee_id: P.P2, remark: 'sick' }], present_rest: true }), c1);
  assert.deepEqual(recs(db), snap);
  // a different absent list: P2 flips back to present (remark cleared), P3 becomes absent
  assert.deepEqual(att.post(db, { date: D, absent: [{ employee_id: P.P3 }], present_rest: true }), { present: 3, absent: 1, leave: 1, unchanged: 0 });
  assert.deepEqual(recs(db).map(r => r.s + ':' + r.status + ':' + r.remark), ['P1:present:null', 'P2:present:null', 'P3:absent:null', 'P5:present:null']);
  // a listed employee on leave is skipped, not written
  const c3 = att.post(db, { date: D, absent: [{ employee_id: P.P4 }] });
  assert.deepEqual(c3, { present: 0, absent: 0, leave: 1, unchanged: 0 });
  assert.equal(recs(db).some(r => r.s === 'P4'), false);
  // without present_rest only the listed absents are written
  att.post(db, { date: D, absent: [{ employee_id: P.P1 }] });
  assert.equal(recs(db).find(r => r.s === 'P1').status, 'absent');
  assert.equal(recs(db).find(r => r.s === 'P2').status, 'present'); // untouched
  // bad input
  h.throwsHttp(() => att.post(db, { date: '2026-03-11', absent: [] }), 400, 'future_date');
  h.throwsHttp(() => att.post(db, { date: D, absent: [{ employee_id: 9999 }] }), 400);
  h.throwsHttp(() => att.post(db, { date: D, absent: [{ employee_id: P.P7 }] }), 400, 'before_joining');
  h.throwsHttp(() => att.post(db, { date: D, absent: [{ employee_id: P.P6 }] }), 400, 'after_last_working_date');
  h.throwsHttp(() => att.post(db, { date: D, absent: 'P1' }), 400);
  db.close();
});

test('daily log post: manual records are never flipped by present_rest', () => {
  const { db, P } = setup();
  att.edit(db, String(P.P1), D, { status: 'absent', remark: 'called in' }); // manual
  att.edit(db, String(P.P3), D, { status: 'present' }); // manual
  const c = att.post(db, { date: D, absent: [], present_rest: true });
  assert.deepEqual(c, { present: 2, absent: 0, leave: 1, unchanged: 2 }); // P2 P5 written; P1 P3 left; P4 on leave
  const m = recs(db);
  assert.deepEqual(m.find(r => r.s === 'P1'), { s: 'P1', status: 'absent', remark: 'called in', source: 'manual' });
  assert.equal(m.find(r => r.s === 'P3').source, 'manual');
  // a listed absent over a manual record changes the status but keeps it manual
  att.post(db, { date: D, absent: [{ employee_id: P.P3, remark: 'gone' }], present_rest: true });
  assert.deepEqual(recs(db).find(r => r.s === 'P3'), { s: 'P3', status: 'absent', remark: 'gone', source: 'manual' });
  db.close();
});

test('daily log post: off day ignores present_rest unless include_off_day; listed absents still written', () => {
  const { db, P } = setup();
  const FRI = '2026-03-06';
  assert.equal(att.dailyLog(db, qs({ date: FRI })).off, true);
  assert.deepEqual(att.post(db, { date: FRI, absent: [{ employee_id: P.P2 }], present_rest: true }), { present: 0, absent: 1, leave: 0, unchanged: 0 });
  assert.deepEqual(recs(db, FRI).map(r => r.s + r.status), ['P2absent']);
  // Working on 03-06: P1 P2 P3 P4 P5 and P6 (resigned, last day 03-09). P4's leave starts 03-09, so no leave here. P2 absent -> 5 present.
  assert.deepEqual(att.post(db, { date: FRI, absent: [{ employee_id: P.P2 }], present_rest: true, include_off_day: true }), { present: 5, absent: 1, leave: 0, unchanged: 0 });
  assert.equal(recs(db, FRI).length, 6);
  db.close();
});

test('attendance single edit and delete: windows, leave, future, manual source', () => {
  const { db, P } = setup();
  const e = att.edit(db, String(P.P1), D, { status: 'present', remark: 'ok' });
  assert.deepEqual([e.status, e.remark, e.source], ['present', 'ok', 'manual']);
  assert.equal(att.edit(db, String(P.P1), D, { status: 'absent' }).remark, null); // upsert replaces the remark
  h.throwsHttp(() => att.edit(db, String(P.P1), '2026-03-11', { status: 'present' }), 400, 'future_date');
  h.throwsHttp(() => att.edit(db, String(P.P7), D, { status: 'present' }), 400, 'before_joining');
  h.throwsHttp(() => att.edit(db, String(P.P6), D, { status: 'present' }), 400, 'after_last_working_date');
  h.throwsHttp(() => att.edit(db, String(P.P4), D, { status: 'present' }), 400, 'on_leave');
  h.throwsHttp(() => att.edit(db, String(P.P1), D, { status: 'late' }), 400);
  h.throwsHttp(() => att.edit(db, String(P.P1), D, { status: 'present', remark: 'x'.repeat(501) }), 400);
  h.throwsHttp(() => att.edit(db, 'abc', D, { status: 'present' }), 400);
  h.throwsHttp(() => att.edit(db, String(P.P1), 'x', { status: 'present' }), 400);
  assert.equal(att.edit(db, String(P.P5), D, { status: 'present' }).employee_id, P.P5); // last working day itself is fine
  assert.equal(att.remove(db, String(P.P1), D).status, 'absent');
  h.throwsHttp(() => att.remove(db, String(P.P1), D), 404);
  db.close();
});

test('matcher: staff id, name contains, all words, ambiguous, not found, numbering, note, short line', () => {
  const rows = [['EMP101', 'Ali Hassan'], ['EMP102', 'Bilal Khan'], ['EMP-7', 'Carlos Diaz'], ['X9', 'Mohammed Saleh'], ['EMP104', 'Mohammed Nasser']]
    .map(([staff_id, name], i) => ({ employee: { id: i + 1, staff_id, name } }));
  const m = matchLines(rows, [
    '1. EMP101 - sick',        // numbering stripped, id token, note after the dash
    '2) bilal khan: fever',    // name contains the whole line, note after the colon
    'Saleh Mohammed',          // not a substring, but every word is in one name
    'Mohammed',                // two names contain it
    'Zzz Unknown',             // nobody
    'ab - x',                  // under 3 characters once cleaned: ignored
    '',                        // blank: ignored
    'EMP-7',                   // an id with a hyphen is not cut into name and note
    'emp104 on leave',         // id token inside a longer line, case-insensitive
    '3. Carlos \u2013 late',   // en dash separates the note
  ].join('\n'));
  assert.deepEqual(m.matched, [
    { line: '1. EMP101 - sick', employee_id: 1, note: 'sick' },
    { line: '2) bilal khan: fever', employee_id: 2, note: 'fever' },
    { line: 'Saleh Mohammed', employee_id: 4, note: null },
    { line: 'EMP-7', employee_id: 3, note: null },
    { line: 'emp104 on leave', employee_id: 5, note: null },
    { line: '3. Carlos \u2013 late', employee_id: 3, note: 'late' },
  ]);
  assert.deepEqual(m.ambiguous, [{ line: 'Mohammed', candidates: [4, 5] }]);
  assert.deepEqual(m.not_found, ['Zzz Unknown']);
});

test('matcher through the API function: matches against that date\'s rows and writes nothing', () => {
  const { db, P } = setup();
  const r = att.match(db, { date: D, text: 'Ali Hassan - late\nDmitri\nFarid Noor\nGita' });
  assert.deepEqual(r.matched.map(x => [x.employee_id, x.note]), [[P.P1, 'late'], [P.P4, null]]); // the leave employee is a row too
  assert.deepEqual(r.not_found, ['Farid Noor', 'Gita']); // P6 left, P7 not joined: not rows on D
  assert.equal(recs(db).length, 0);
  h.throwsHttp(() => att.match(db, { date: '2026-03-11', text: 'x' }), 400, 'future_date');
  h.throwsHttp(() => att.match(db, { date: D, text: 5 }), 400);
  db.close();
});

test('daily log: only_unmarked marks the rest present and keeps every saved mark', () => {
  const { db, P } = setup();
  att.post(db, { date: D, absent: [{ employee_id: P.P1, remark: 'Sick' }] }); // a daily_log absent, not hand-edited
  att.edit(db, String(P.P2), D, { status: 'absent' });
  const out = att.post(db, { date: D, absent: [], present_rest: true, only_unmarked: true });
  assert.equal(out.present, 2); // P3 and P5
  assert.deepEqual(recs(db).map(r => [r.s, r.status]), [['P1', 'absent'], ['P2', 'absent'], ['P3', 'present'], ['P5', 'present']]);
});
