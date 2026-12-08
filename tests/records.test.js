'use strict';
const h = require('./helpers');
const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fields = require('../server/fields');
const records = require('../server/records');
const lists = require('../server/lists');
after(h.cleanup);

const qs = (o) => new URLSearchParams(o);
const employee = (db, n, extra = {}) => records.create(db, 'employee', { staff_id: 'S' + n, name: 'Employee ' + n, ...extra });
const names = (r) => r.items.map(i => i.name);

test('8. records: unknown/archived keys, partial update, new required field, delete/restore, staff_id reuse, site delete', () => {
  const db = h.newDb();
  const f = fields.create(db, 'employee', { label: 'Badge', type: 'text' });
  fields.create(db, 'employee', { label: 'Shirt', type: 'text' });
  h.throwsHttp(() => employee(db, 1, { custom: { nope: 'x' } }), 400);
  h.throwsHttp(() => employee(db, 1, { bogus: 1 }), 400);
  const w = employee(db, 1, { custom: { badge: 'B1', shirt: 'M' } });

  // partial update keeps the other keys
  const u = records.update(db, 'employee', w.id, { custom: { shirt: 'L' } });
  assert.deepEqual(u.custom, { badge: 'B1', shirt: 'L' });
  assert.equal(u.name, 'Employee 1');

  // archived key refused on write
  fields.setArchived(db, 'employee', f.id, true);
  h.throwsHttp(() => records.update(db, 'employee', w.id, { custom: { badge: 'B2' } }), 400);
  fields.setArchived(db, 'employee', f.id, false);

  // a new required field does not block updating an old record, but does block creating
  fields.create(db, 'employee', { label: 'Visa', type: 'text', required: true });
  assert.equal(records.update(db, 'employee', w.id, { name: 'Renamed' }).name, 'Renamed');
  h.throwsHttp(() => employee(db, 2), 400);
  h.throwsHttp(() => records.update(db, 'employee', w.id, { custom: { visa: null } }), 400);

  // delete hides, restore returns the same id
  records.remove(db, 'employee', w.id);
  assert.equal(records.list(db, 'employee', qs({})).total, 0);
  assert.equal(records.list(db, 'employee', qs({ includeDeleted: '1' })).total, 1);
  assert.equal(records.list(db, 'employee', qs({ q: 'Renamed' })).total, 0);
  h.throwsHttp(() => records.get(db, 'employee', w.id), 404);
  assert.equal(records.get(db, 'employee', w.id, { includeDeleted: true }).id, w.id);

  // the deleted employee's staff_id can be reused; restoring then collides
  const w2 = employee(db, 1, { custom: { visa: 'V' } });
  assert.notEqual(w2.id, w.id);
  h.throwsHttp(() => records.restore(db, 'employee', w.id), 409, 'duplicate');
  records.remove(db, 'employee', w2.id);
  const back = records.restore(db, 'employee', w.id);
  assert.equal(back.id, w.id);
  assert.equal(back.custom.badge, 'B1');
  h.throwsHttp(() => employee(db, 1, { custom: { visa: 'V' } }), 409, 'duplicate');

  // site with employees cannot be deleted
  const s = records.create(db, 'site', { name: 'Plant' });
  assert.equal(s.active, true);
  h.throwsHttp(() => records.create(db, 'site', { name: 'Plant' }), 409);
  records.update(db, 'employee', w.id, { site_id: s.id });
  h.throwsHttp(() => records.update(db, 'employee', w.id, { site_id: 9999 }), 400);
  assert.equal(h.throwsHttp(() => records.remove(db, 'site', s.id), 409, 'site_in_use').extra.count, 1);
  records.remove(db, 'employee', w.id);
  records.remove(db, 'site', s.id);
  assert.equal(records.restore(db, 'site', s.id).id, s.id);
  h.throwsHttp(() => records.get(db, 'employee', 'abc'), 404);
  db.close();
});

test('9. filters: exact, q across show_filter fields, injection, LIKE escaping, number/yesno, bad sort/dir', () => {
  const db = h.newDb();
  fields.create(db, 'employee', { label: 'Age', type: 'number' });
  fields.create(db, 'employee', { label: 'Has licence', type: 'yesno' });
  fields.create(db, 'employee', { label: 'Note', type: 'text' }); // not show_filter
  fields.create(db, 'employee', { label: 'City', type: 'text', show_filter: true });
  const site = records.create(db, 'site', { name: 'North' });
  employee(db, 1, { site_id: site.id, custom: { age: 5, has_licence: true, city: 'Riyadh', note: 'secretword' } });
  employee(db, 2, { custom: { age: 6, has_licence: false, city: 'Jeddah' } });
  employee(db, 3, { name: '100% sure', custom: { age: 50, city: 'a_b' } });
  employee(db, 4, { name: 'Zed' });

  assert.deepEqual(names(records.list(db, 'employee', qs({ 'f.staff_id': 'S2' }))), ['Employee 2']);
  assert.deepEqual(names(records.list(db, 'employee', qs({ 'f.site_id': String(site.id) }))), ['Employee 1']);
  assert.deepEqual(names(records.list(db, 'employee', qs({ 'f.city': 'Jeddah' }))), ['Employee 2']);
  assert.deepEqual(names(records.list(db, 'employee', qs({ q: 'riyad' }))), ['Employee 1']);
  assert.equal(records.list(db, 'employee', qs({ q: 'secretword' })).total, 0); // note has no show_filter
  assert.deepEqual(names(records.list(db, 'employee', qs({ q: 'S3' }))), ['100% sure']); // core text field

  h.throwsHttp(() => records.list(db, 'employee', qs({ "f.x') OR 1=1--": '1' })), 400);
  h.throwsHttp(() => records.list(db, 'employee', qs({ 'f.name; DROP TABLE employees': '1' })), 400);
  h.throwsHttp(() => records.list(db, 'employee', qs({ sort: 'name; DROP TABLE employees' })), 400);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM employees').get().n, 4);
  // a quote in a value is just data
  assert.equal(records.list(db, 'employee', qs({ 'f.city': "' OR 1=1--" })).total, 0);

  assert.deepEqual(names(records.list(db, 'employee', qs({ q: '%' }))), ['100% sure']);
  assert.deepEqual(names(records.list(db, 'employee', qs({ q: '_' }))), ['100% sure']); // matches the literal _ in city a_b only
  assert.equal(records.list(db, 'employee', qs({ q: '\\' })).total, 0);

  assert.deepEqual(names(records.list(db, 'employee', qs({ 'f.age': '5' }))), ['Employee 1']);
  assert.deepEqual(names(records.list(db, 'employee', qs({ 'f.has_licence': 'true' }))), ['Employee 1']);
  assert.deepEqual(names(records.list(db, 'employee', qs({ 'f.has_licence': 'false' }))), ['Employee 2']);
  h.throwsHttp(() => records.list(db, 'employee', qs({ 'f.age': 'abc' })), 400);
  h.throwsHttp(() => records.list(db, 'employee', qs({ 'f.has_licence': 'maybe' })), 400);

  assert.deepEqual(names(records.list(db, 'employee', qs({ sort: 'age', dir: 'desc', 'f.city': 'Riyadh' }))), ['Employee 1']);
  assert.deepEqual(records.list(db, 'employee', qs({ sort: 'age', dir: 'desc', size: '2' })).items.map(i => i.custom.age), [50, 6]);
  assert.equal(records.list(db, 'employee', qs({ sort: 'name', page: '2', size: '3' })).items.length, 1);
  assert.equal(records.list(db, 'employee', qs({ size: '2' })).total, 4);
  h.throwsHttp(() => records.list(db, 'employee', qs({ sort: 'bogus' })), 400);
  h.throwsHttp(() => records.list(db, 'employee', qs({ dir: 'sideways' })), 400);
  h.throwsHttp(() => records.list(db, 'employee', qs({ size: '501' })), 400);
  h.throwsHttp(() => records.list(db, 'employee', qs({ page: '0' })), 400);
  fields.setArchived(db, 'employee', fields.list(db, 'employee', false).find(f => f.key === 'age').id, true);
  h.throwsHttp(() => records.list(db, 'employee', qs({ sort: 'age' })), 400);
  h.throwsHttp(() => records.list(db, 'employee', qs({ 'f.age': '5' })), 400);
  db.close();
});

test('10. list rename cascades to employees; archived value stays on its records', () => {
  const db = h.newDb();
  const p = lists.addValue(db, 'positions', { value: 'Welder' });
  lists.addValue(db, 'positions', { value: 'Rigger' });
  h.throwsHttp(() => lists.addValue(db, 'positions', { value: 'Welder' }), 409);
  h.throwsHttp(() => lists.addValue(db, 'nope', { value: 'x' }), 404);
  const w = employee(db, 1, { position: 'Welder' });
  h.throwsHttp(() => employee(db, 2, { position: 'Nobody' }), 400);
  lists.renameValue(db, 'positions', p.id, { value: 'Senior welder' });
  assert.equal(records.get(db, 'employee', w.id).position, 'Senior welder');
  h.throwsHttp(() => lists.renameValue(db, 'positions', p.id, { value: 'Rigger' }), 409);
  assert.equal(records.get(db, 'employee', w.id).position, 'Senior welder'); // failed rename changed nothing
  lists.setValueArchived(db, 'positions', p.id, true);
  assert.ok(!lists.listValues(db, 'positions', false).some(v => v.id === p.id));
  assert.ok(lists.listValues(db, 'positions', true).some(v => v.id === p.id));
  assert.equal(records.get(db, 'employee', w.id).position, 'Senior welder');
  lists.setValueArchived(db, 'positions', p.id, false);
  assert.ok(lists.listValues(db, 'positions', false).some(v => v.id === p.id));
  db.close();
});

test('14. statuses: the group drives the logic; a new working-group status counts as working', () => {
  const db = h.newDb();
  h.throwsHttp(() => lists.addStatus(db, { label: 'Maternity leave', group: 'leave' }), 400); // leave is a record, not a group
  const s = lists.addStatus(db, { label: 'Maternity leave', group: 'working' });
  assert.equal(s.value, 'maternity_leave');
  assert.equal(lists.statusGroup(db, 'maternity_leave'), 'working');
  assert.equal(lists.statusGroup(db, 'active'), 'working');
  assert.equal(lists.statusGroup(db, 'nope'), null);
  const w = employee(db, 1, { status: 'maternity_leave' });
  assert.equal(lists.statusGroup(db, w.status), 'working');
  h.throwsHttp(() => employee(db, 2, { status: 'nope' }), 400);
  assert.equal(employee(db, 3).status, 'active'); // default
  h.throwsHttp(() => lists.addStatus(db, { label: 'X', group: 'weird' }), 400);
  h.throwsHttp(() => lists.addStatus(db, { label: 'Maternity leave', group: 'working' }), 409);
  // value never changes; label and group can
  h.throwsHttp(() => lists.updateStatus(db, s.id, { value: 'other' }), 400);
  assert.equal(lists.updateStatus(db, s.id, { label: 'Parental', group: 'inactive' }).value, 'maternity_leave');
  assert.equal(lists.statusGroup(db, 'maternity_leave'), 'inactive');
  // archive hides from the picker, record keeps it
  lists.setStatusArchived(db, s.id, true);
  assert.ok(!lists.listStatuses(db, false).some(x => x.id === s.id));
  assert.equal(records.get(db, 'employee', w.id).status, 'maternity_leave');
  lists.setStatusArchived(db, s.id, false);
  assert.ok(lists.listStatuses(db, false).some(x => x.id === s.id));
  db.close();
});
