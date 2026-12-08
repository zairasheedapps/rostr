'use strict';
process.env.ROSTR_TODAY = '2026-03-10';
const h = require('./helpers');
const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const records = require('../server/records');
const lists = require('../server/lists');
const events = require('../server/events');
const working = require('../server/working');
after(h.cleanup);

const mk = (db, n, x = {}) => records.create(db, 'employee', { staff_id: 'S' + n, name: 'Employee ' + n, ...x });
const evs = (db, id) => events.list(db, id).map(e => [e.type, e.from_value, e.to_value, e.effective_date]);
const count = (db) => db.prepare('SELECT COUNT(*) n FROM events').get().n;

test('events: each tracked change writes one event with effective_date and note; no-ops write none', () => {
  const db = h.newDb();
  const s1 = records.create(db, 'site', { name: 'One' }), s2 = records.create(db, 'site', { name: 'Two' });
  lists.addValue(db, 'positions', { value: 'Welder' });
  const w = mk(db, 1, { site_id: s1.id, joining_date: '2026-01-05' });
  assert.deepEqual(evs(db, w.id), [['created', null, null, '2026-03-10']]);

  records.update(db, 'employee', w.id, { status: 'inactive', site_id: s2.id, position: 'Welder', effective_date: '2026-03-01', note: 'moved' });
  const e = events.list(db, w.id);
  assert.equal(e.length, 4); // created + status + site + position
  const bytype = Object.fromEntries(e.map(x => [x.type, x]));
  assert.deepEqual([bytype.status.from_value, bytype.status.to_value, bytype.status.effective_date, bytype.status.note], ['active', 'inactive', '2026-03-01', 'moved']);
  assert.deepEqual([bytype.site.from_value, bytype.site.to_value], [String(s1.id), String(s2.id)]);
  assert.deepEqual([bytype.position.from_value, bytype.position.to_value], [null, 'Welder']);

  const n = count(db);
  records.update(db, 'employee', w.id, { name: 'Renamed', status: 'inactive' }); // not tracked / unchanged
  assert.equal(count(db), n);

  // future effective_date is refused and nothing is written or changed
  h.throwsHttp(() => records.update(db, 'employee', w.id, { status: 'active', effective_date: '2026-03-11' }), 400, 'future_date');
  assert.equal(records.get(db, 'employee', w.id).status, 'inactive');
  assert.equal(count(db), n);
  h.throwsHttp(() => records.update(db, 'employee', w.id, { status: 'active', effective_date: 'soon' }), 400);

  // a failed update writes no event: the duplicate staff_id fails after the status change was validated
  mk(db, 2);
  h.throwsHttp(() => records.update(db, 'employee', w.id, { status: 'active', staff_id: 'S2' }), 409);
  assert.equal(count(db), n + 1); // only employee 2's "created"
  assert.equal(records.get(db, 'employee', w.id).status, 'inactive');

  // delete and restore
  records.remove(db, 'employee', w.id);
  records.restore(db, 'employee', w.id);
  assert.deepEqual(events.list(db, w.id).slice(0, 2).map(x => x.type).sort(), ['deleted', 'restored']);
  db.close();
});

test('events: the list is newest first (by entry); status_since follows the latest status event', () => {
  const db = h.newDb();
  const w = mk(db, 1, { joining_date: '2026-01-05' });
  assert.equal(records.get(db, 'employee', w.id).status_since, '2026-01-05'); // no status event: joining date
  const nj = mk(db, 2);
  assert.equal(records.get(db, 'employee', nj.id).status_since, nj.created_at.slice(0, 10)); // no joining date: created date
  records.update(db, 'employee', w.id, { status: 'inactive', effective_date: '2026-02-01' });
  records.update(db, 'employee', w.id, { status: 'active', effective_date: '2026-02-20' });
  assert.equal(records.get(db, 'employee', w.id).status_since, '2026-02-20');
  assert.deepEqual(evs(db, w.id).map(x => x[0] + x[3]), ['status2026-02-20', 'status2026-02-01', 'created2026-03-10']);
  h.throwsHttp(() => records.get(db, 'employee', 9999), 404);
  db.close();
});

test('replacement: not itself, type required with the link, replaced_by is computed', () => {
  const db = h.newDb();
  const old = mk(db, 1, { status: 'resigned' });
  h.throwsHttp(() => mk(db, 2, { replaces_id: old.id }), 400); // type missing
  h.throwsHttp(() => mk(db, 2, { replacement_type: 'permanent' }), 400); // type without link
  h.throwsHttp(() => mk(db, 2, { replaces_id: 9999, replacement_type: 'permanent' }), 400); // must exist
  h.throwsHttp(() => mk(db, 2, { replaces_id: old.id, replacement_type: 'forever' }), 400);
  const nw = mk(db, 2, { replaces_id: old.id, replacement_type: 'permanent' });
  assert.equal(nw.replaces_id, old.id);
  assert.equal(nw.no_replacement_needed, false);
  h.throwsHttp(() => records.update(db, 'employee', nw.id, { replaces_id: nw.id }), 400); // itself
  assert.deepEqual(records.get(db, 'employee', old.id).replaced_by, [{ id: nw.id, name: 'Employee 2', replacement_type: 'permanent' }]);
  // clearing the link clears the type with it
  const cleared = records.update(db, 'employee', nw.id, { replaces_id: null });
  assert.equal(cleared.replacement_type, null);
  assert.deepEqual(records.get(db, 'employee', old.id).replaced_by, []);
  // the replaced employee may be deleted and still be pointed at
  records.remove(db, 'employee', old.id);
  assert.equal(records.update(db, 'employee', nw.id, { replaces_id: old.id, replacement_type: 'temporary' }).replacement_type, 'temporary');
  // a deleted replacement no longer counts in replaced_by
  records.restore(db, 'employee', old.id);
  records.remove(db, 'employee', nw.id);
  assert.deepEqual(records.get(db, 'employee', old.id).replaced_by, []);
  db.close();
});

test('open slots: offboarded, live, unreplaced, not marked no_replacement_needed; days_vacant never below 0', () => {
  const db = h.newDb();
  const a = mk(db, 1, { status: 'resigned', last_working_date: '2026-03-01' });
  const b = mk(db, 2, { status: 'offboarded', last_working_date: '2026-03-20' }); // future last day: 0, not negative
  const c = mk(db, 3, { status: 'resigned', no_replacement_needed: true });
  const d = mk(db, 4, { status: 'resigned', last_working_date: '2026-02-01' });
  mk(db, 5, { replaces_id: d.id, replacement_type: 'temporary' }); // a live replacement fills d
  const e = mk(db, 6, { status: 'active' }); // not offboarded
  const f = mk(db, 7, { status: 'resigned' }); // no last working date, no status event, created today
  const g = mk(db, 8);
  records.update(db, 'employee', g.id, { status: 'resigned', effective_date: '2026-03-03' }); // no lwd: counted from the status event
  const slots = working.openSlots(db);
  assert.deepEqual(slots.map(s => [s.employee.id, s.days_vacant]).sort((x, y) => x[0] - y[0]),
    // a: 03-01 to 03-10 = 9; b: future = 0; f: created today = 0; g: 03-03 to 03-10 = 7
    [[a.id, 9], [b.id, 0], [f.id, 0], [g.id, 7]]);
  assert.ok(!slots.some(s => [c.id, d.id, e.id].includes(s.employee.id)));
  // when the replacement is deleted the slot opens again
  records.remove(db, 'employee', db.prepare("SELECT id FROM employees WHERE staff_id = 'S5'").get().id);
  assert.ok(working.openSlots(db).some(s => s.employee.id === d.id));
  // a deleted offboarded employee is no slot
  records.remove(db, 'employee', a.id);
  assert.ok(!working.openSlots(db).some(s => s.employee.id === a.id));
  db.close();
});

test('working on D: joining and last-working-date edges; offboarded until the last day', () => {
  const db = h.newDb();
  const ids = {};
  const add = (k, x) => { ids[k] = mk(db, k, x).id; };
  add('plain', {});
  add('joins_d', { joining_date: '2026-03-10' });
  add('joins_after', { joining_date: '2026-03-11' });
  add('lwd_d', { last_working_date: '2026-03-10' }); // working status, last day is D
  add('lwd_before', { last_working_date: '2026-03-09' });
  add('off_until_d', { status: 'resigned', last_working_date: '2026-03-10' });
  add('off_before', { status: 'resigned', last_working_date: '2026-03-09' });
  add('off_no_lwd', { status: 'resigned' });
  add('off_joins_after', { status: 'resigned', joining_date: '2026-03-11', last_working_date: '2026-03-20' });
  add('inactive', { status: 'inactive' });
  add('deleted', {});
  records.remove(db, 'employee', ids.deleted);
  const on = (D) => working.workingOn(db, D).map(w => w.staff_id.slice(1)).sort();
  assert.deepEqual(on('2026-03-10'), ['joins_d', 'lwd_d', 'off_until_d', 'plain']);
  assert.deepEqual(on('2026-03-09'), ['lwd_before', 'lwd_d', 'off_before', 'off_until_d', 'plain']);
  assert.deepEqual(on('2026-03-11'), ['joins_after', 'joins_d', 'off_joins_after', 'plain']);
  db.close();
});

test('shift meta: times validated, overnight allowed, shifts only', () => {
  const db = h.newDb();
  const day = lists.addValue(db, 'shifts', { value: 'Day', meta: { start: '07:00', end: '15:30' } });
  assert.deepEqual(day.meta, { start: '07:00', end: '15:30' });
  const night = lists.addValue(db, 'shifts', { value: 'Night', meta: { start: '22:00', end: '06:00' } });
  assert.equal(night.meta.end, '06:00');
  assert.deepEqual(lists.addValue(db, 'shifts', { value: 'Open' }).meta, {});
  assert.deepEqual(lists.addValue(db, 'shifts', { value: 'Half', meta: { start: '08:00' } }).meta, { start: '08:00' });
  h.throwsHttp(() => lists.addValue(db, 'shifts', { value: 'Bad', meta: { start: '25:00' } }), 400);
  h.throwsHttp(() => lists.addValue(db, 'shifts', { value: 'Bad', meta: { start: '7:00' } }), 400);
  h.throwsHttp(() => lists.addValue(db, 'shifts', { value: 'Bad', meta: { color: 'red' } }), 400);
  h.throwsHttp(() => lists.addValue(db, 'positions', { value: 'Bad', meta: { start: '07:00' } }), 400);
  assert.deepEqual(lists.renameValue(db, 'shifts', day.id, { meta: { start: '06:00', end: '14:00' } }).meta, { start: '06:00', end: '14:00' });
  assert.equal(lists.renameValue(db, 'shifts', day.id, { value: 'Morning' }).meta.start, '06:00'); // a rename keeps meta
  // leave type rename cascades to leaves
  const w = mk(db, 1);
  const lv = require('../server/leaves').create(db, { employee_id: w.id, type: 'Annual', from_date: '2026-03-01', to_date: '2026-03-02' });
  const t = lists.listValues(db, 'leave_types').find(x => x.value === 'Annual');
  lists.renameValue(db, 'leave_types', t.id, { value: 'Yearly' });
  assert.equal(db.prepare('SELECT type FROM leaves WHERE id = ?').get(lv.id).type, 'Yearly');
  db.close();
});
