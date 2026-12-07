'use strict';
const h = require('./helpers');
const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fields = require('../server/fields');
const records = require('../server/records');
const lists = require('../server/lists');
after(h.cleanup);

const qs = (o) => new URLSearchParams(o);
const worker = (db, n, extra = {}) => records.create(db, 'worker', { staff_id: 'S' + n, name: 'Worker ' + n, ...extra });
const names = (r) => r.items.map(i => i.name);

test('8. records: unknown/archived keys, partial update, new required field, delete/restore, staff_id reuse, site delete', () => {
  const db = h.newDb();
  const f = fields.create(db, 'worker', { label: 'Badge', type: 'text' });
  fields.create(db, 'worker', { label: 'Shirt', type: 'text' });
  h.throwsHttp(() => worker(db, 1, { custom: { nope: 'x' } }), 400);
  h.throwsHttp(() => worker(db, 1, { bogus: 1 }), 400);
  const w = worker(db, 1, { custom: { badge: 'B1', shirt: 'M' } });

  // partial update keeps the other keys
  const u = records.update(db, 'worker', w.id, { custom: { shirt: 'L' } });
  assert.deepEqual(u.custom, { badge: 'B1', shirt: 'L' });
  assert.equal(u.name, 'Worker 1');

  // archived key refused on write
  fields.setArchived(db, 'worker', f.id, true);
  h.throwsHttp(() => records.update(db, 'worker', w.id, { custom: { badge: 'B2' } }), 400);
  fields.setArchived(db, 'worker', f.id, false);

  // a new required field does not block updating an old record, but does block creating
  fields.create(db, 'worker', { label: 'Visa', type: 'text', required: true });
  assert.equal(records.update(db, 'worker', w.id, { name: 'Renamed' }).name, 'Renamed');
  h.throwsHttp(() => worker(db, 2), 400);
  h.throwsHttp(() => records.update(db, 'worker', w.id, { custom: { visa: null } }), 400);

  // delete hides, restore returns the same id
  records.remove(db, 'worker', w.id);
  assert.equal(records.list(db, 'worker', qs({})).total, 0);
  assert.equal(records.list(db, 'worker', qs({ includeDeleted: '1' })).total, 1);
  assert.equal(records.list(db, 'worker', qs({ q: 'Renamed' })).total, 0);
  h.throwsHttp(() => records.get(db, 'worker', w.id), 404);
  assert.equal(records.get(db, 'worker', w.id, { includeDeleted: true }).id, w.id);

  // the deleted worker's staff_id can be reused; restoring then collides
  const w2 = worker(db, 1, { custom: { visa: 'V' } });
  assert.notEqual(w2.id, w.id);
  h.throwsHttp(() => records.restore(db, 'worker', w.id), 409, 'duplicate');
  records.remove(db, 'worker', w2.id);
  const back = records.restore(db, 'worker', w.id);
  assert.equal(back.id, w.id);
  assert.equal(back.custom.badge, 'B1');
  h.throwsHttp(() => worker(db, 1, { custom: { visa: 'V' } }), 409, 'duplicate');

  // site with workers cannot be deleted
  const s = records.create(db, 'site', { name: 'Plant' });
  assert.equal(s.active, true);
  h.throwsHttp(() => records.create(db, 'site', { name: 'Plant' }), 409);
  records.update(db, 'worker', w.id, { site_id: s.id });
  h.throwsHttp(() => records.update(db, 'worker', w.id, { site_id: 9999 }), 400);
  assert.equal(h.throwsHttp(() => records.remove(db, 'site', s.id), 409, 'site_in_use').extra.count, 1);
  records.remove(db, 'worker', w.id);
  records.remove(db, 'site', s.id);
  assert.equal(records.restore(db, 'site', s.id).id, s.id);
  h.throwsHttp(() => records.get(db, 'worker', 'abc'), 404);
  db.close();
});

test('9. filters: exact, q across show_filter fields, injection, LIKE escaping, number/yesno, bad sort/dir', () => {
  const db = h.newDb();
  fields.create(db, 'worker', { label: 'Age', type: 'number' });
  fields.create(db, 'worker', { label: 'Has licence', type: 'yesno' });
  fields.create(db, 'worker', { label: 'Note', type: 'text' }); // not show_filter
  fields.create(db, 'worker', { label: 'City', type: 'text', show_filter: true });
  const site = records.create(db, 'site', { name: 'North' });
  worker(db, 1, { site_id: site.id, custom: { age: 5, has_licence: true, city: 'Riyadh', note: 'secretword' } });
  worker(db, 2, { custom: { age: 6, has_licence: false, city: 'Jeddah' } });
  worker(db, 3, { name: '100% sure', custom: { age: 50, city: 'a_b' } });
  worker(db, 4, { name: 'Zed' });

  assert.deepEqual(names(records.list(db, 'worker', qs({ 'f.staff_id': 'S2' }))), ['Worker 2']);
  assert.deepEqual(names(records.list(db, 'worker', qs({ 'f.site_id': String(site.id) }))), ['Worker 1']);
  assert.deepEqual(names(records.list(db, 'worker', qs({ 'f.city': 'Jeddah' }))), ['Worker 2']);
  assert.deepEqual(names(records.list(db, 'worker', qs({ q: 'riyad' }))), ['Worker 1']);
  assert.equal(records.list(db, 'worker', qs({ q: 'secretword' })).total, 0); // note has no show_filter
  assert.deepEqual(names(records.list(db, 'worker', qs({ q: 'S3' }))), ['100% sure']); // core text field

  h.throwsHttp(() => records.list(db, 'worker', qs({ "f.x') OR 1=1--": '1' })), 400);
  h.throwsHttp(() => records.list(db, 'worker', qs({ 'f.name; DROP TABLE workers': '1' })), 400);
  h.throwsHttp(() => records.list(db, 'worker', qs({ sort: 'name; DROP TABLE workers' })), 400);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM workers').get().n, 4);
  // a quote in a value is just data
  assert.equal(records.list(db, 'worker', qs({ 'f.city': "' OR 1=1--" })).total, 0);

  assert.deepEqual(names(records.list(db, 'worker', qs({ q: '%' }))), ['100% sure']);
  assert.deepEqual(names(records.list(db, 'worker', qs({ q: '_' }))), ['100% sure']); // matches the literal _ in city a_b only
  assert.equal(records.list(db, 'worker', qs({ q: '\\' })).total, 0);

  assert.deepEqual(names(records.list(db, 'worker', qs({ 'f.age': '5' }))), ['Worker 1']);
  assert.deepEqual(names(records.list(db, 'worker', qs({ 'f.has_licence': 'true' }))), ['Worker 1']);
  assert.deepEqual(names(records.list(db, 'worker', qs({ 'f.has_licence': 'false' }))), ['Worker 2']);
  h.throwsHttp(() => records.list(db, 'worker', qs({ 'f.age': 'abc' })), 400);
  h.throwsHttp(() => records.list(db, 'worker', qs({ 'f.has_licence': 'maybe' })), 400);

  assert.deepEqual(names(records.list(db, 'worker', qs({ sort: 'age', dir: 'desc', 'f.city': 'Riyadh' }))), ['Worker 1']);
  assert.deepEqual(records.list(db, 'worker', qs({ sort: 'age', dir: 'desc', size: '2' })).items.map(i => i.custom.age), [50, 6]);
  assert.equal(records.list(db, 'worker', qs({ sort: 'name', page: '2', size: '3' })).items.length, 1);
  assert.equal(records.list(db, 'worker', qs({ size: '2' })).total, 4);
  h.throwsHttp(() => records.list(db, 'worker', qs({ sort: 'bogus' })), 400);
  h.throwsHttp(() => records.list(db, 'worker', qs({ dir: 'sideways' })), 400);
  h.throwsHttp(() => records.list(db, 'worker', qs({ size: '501' })), 400);
  h.throwsHttp(() => records.list(db, 'worker', qs({ page: '0' })), 400);
  fields.setArchived(db, 'worker', fields.list(db, 'worker', false).find(f => f.key === 'age').id, true);
  h.throwsHttp(() => records.list(db, 'worker', qs({ sort: 'age' })), 400);
  h.throwsHttp(() => records.list(db, 'worker', qs({ 'f.age': '5' })), 400);
  db.close();
});

test('10. list rename cascades to workers; archived value stays on its records', () => {
  const db = h.newDb();
  const p = lists.addValue(db, 'positions', { value: 'Welder' });
  lists.addValue(db, 'positions', { value: 'Rigger' });
  h.throwsHttp(() => lists.addValue(db, 'positions', { value: 'Welder' }), 409);
  h.throwsHttp(() => lists.addValue(db, 'nope', { value: 'x' }), 404);
  const w = worker(db, 1, { position: 'Welder' });
  h.throwsHttp(() => worker(db, 2, { position: 'Nobody' }), 400);
  lists.renameValue(db, 'positions', p.id, { value: 'Senior welder' });
  assert.equal(records.get(db, 'worker', w.id).position, 'Senior welder');
  h.throwsHttp(() => lists.renameValue(db, 'positions', p.id, { value: 'Rigger' }), 409);
  assert.equal(records.get(db, 'worker', w.id).position, 'Senior welder'); // failed rename changed nothing
  lists.setValueArchived(db, 'positions', p.id, true);
  assert.ok(!lists.listValues(db, 'positions', false).some(v => v.id === p.id));
  assert.ok(lists.listValues(db, 'positions', true).some(v => v.id === p.id));
  assert.equal(records.get(db, 'worker', w.id).position, 'Senior welder');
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
  const w = worker(db, 1, { status: 'maternity_leave' });
  assert.equal(lists.statusGroup(db, w.status), 'working');
  h.throwsHttp(() => worker(db, 2, { status: 'nope' }), 400);
  assert.equal(worker(db, 3).status, 'active'); // default
  h.throwsHttp(() => lists.addStatus(db, { label: 'X', group: 'weird' }), 400);
  h.throwsHttp(() => lists.addStatus(db, { label: 'Maternity leave', group: 'working' }), 409);
  // value never changes; label and group can
  h.throwsHttp(() => lists.updateStatus(db, s.id, { value: 'other' }), 400);
  assert.equal(lists.updateStatus(db, s.id, { label: 'Parental', group: 'inactive' }).value, 'maternity_leave');
  assert.equal(lists.statusGroup(db, 'maternity_leave'), 'inactive');
  // archive hides from the picker, record keeps it
  lists.setStatusArchived(db, s.id, true);
  assert.ok(!lists.listStatuses(db, false).some(x => x.id === s.id));
  assert.equal(records.get(db, 'worker', w.id).status, 'maternity_leave');
  lists.setStatusArchived(db, s.id, false);
  assert.ok(lists.listStatuses(db, false).some(x => x.id === s.id));
  db.close();
});
