'use strict';
const h = require('./helpers');
const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fields = require('../server/fields');
const records = require('../server/records');
const { checkValue } = require('../server/validate');
after(h.cleanup);

const mkSite = (db, name = 'S1') => records.create(db, 'site', { name });
const mkEmployee = (db, extra = {}) => records.create(db, 'employee', { staff_id: 'W' + Math.random(), name: 'A', ...extra });

test('2. field create: key from label, duplicates numbered, reserved key refused', () => {
  const db = h.newDb();
  assert.equal(fields.create(db, 'employee', { label: 'Blood Group!', type: 'text' }).key, 'blood_group');
  assert.equal(fields.create(db, 'employee', { label: 'Blood group', type: 'text' }).key, 'blood_group_2');
  assert.equal(fields.create(db, 'employee', { label: 'Blood group', type: 'text' }).key, 'blood_group_3');
  assert.equal(fields.create(db, 'employee', { label: '2nd phone', type: 'phone' }).key, 'f_2nd_phone');
  assert.equal(fields.create(db, 'employee', { label: 'x'.repeat(60), type: 'text' }).key.length, 40);
  h.throwsHttp(() => fields.create(db, 'employee', { label: 'Name', type: 'text' }), 400, 'reserved_key');
  h.throwsHttp(() => fields.create(db, 'employee', { label: 'Staff ID', type: 'text' }), 400, 'reserved_key');
  h.throwsHttp(() => fields.create(db, 'site', { label: 'Active', type: 'yesno' }), 400, 'reserved_key');
  h.throwsHttp(() => fields.create(db, 'employee', { label: 'Id', type: 'text' }), 400, 'reserved_key');
  h.throwsHttp(() => fields.create(db, 'employee', { label: 'X', type: 'nope' }), 400);
  h.throwsHttp(() => fields.create(db, 'employee', { label: 'X', type: 'select' }), 400);
  db.close();
});

test('3. every type: good value passes, bad value refused, required refuses null', () => {
  const good = {
    text: ['abc', 1], longtext: ['x'.repeat(5000), 'x'.repeat(5001)], number: [3.5, '3'], date: ['2024-02-29', '2023-02-29'],
    select: ['A', 'C'], yesno: [false, 'yes'], phone: ['+966 (50) 123-4567', '12 34'], email: ['a@b.co', 'a@b'], file: ['uploads/a.pdf', 5],
  };
  const f = (type) => ({ label: 'F', type, options: ['A', 'B'], required: false });
  for (const [type, [ok, no]] of Object.entries(good)) {
    assert.equal(checkValue(f(type), ok), ok, type);
    h.throwsHttp(() => checkValue(f(type), no), 400);
    assert.equal(checkValue(f(type), null), null);
    h.throwsHttp(() => checkValue({ ...f(type), required: true }, null), 400);
  }
  assert.equal(checkValue(f('text'), 'x'.repeat(500)).length, 500);
  h.throwsHttp(() => checkValue(f('text'), 'x'.repeat(501)), 400);
  h.throwsHttp(() => checkValue(f('number'), NaN), 400);
  h.throwsHttp(() => checkValue(f('date'), '2024-13-01'), 400);
  assert.equal(checkValue(f('text'), ''), null);
  // through a real record
  const db = h.newDb();
  fields.create(db, 'employee', { label: 'Age', type: 'number', required: true });
  h.throwsHttp(() => mkEmployee(db), 400);
  h.throwsHttp(() => mkEmployee(db, { custom: { age: null } }), 400);
  h.throwsHttp(() => mkEmployee(db, { custom: { age: 'old' } }), 400);
  assert.equal(mkEmployee(db, { custom: { age: 30 } }).custom.age, 30);
  db.close();
});

test('4. rename keeps the key and existing values', () => {
  const db = h.newDb();
  const f = fields.create(db, 'employee', { label: 'Licence', type: 'text' });
  const w = mkEmployee(db, { custom: { licence: 'L1' } });
  const r = fields.update(db, 'employee', f.id, { label: 'Driving licence' });
  assert.equal(r.key, 'licence');
  assert.equal(r.label, 'Driving licence');
  assert.equal(records.get(db, 'employee', w.id).custom.licence, 'L1');
  db.close();
});

test('5. type-change guard: 409 with count, then success after the values are fixed', () => {
  const db = h.newDb();
  const f = fields.create(db, 'employee', { label: 'Score', type: 'text' });
  const a = mkEmployee(db, { custom: { score: 'high' } });
  const b = mkEmployee(db, { custom: { score: 'low' } });
  mkEmployee(db, { custom: { score: '7' } });
  const e = h.throwsHttp(() => fields.update(db, 'employee', f.id, { type: 'number' }), 409, 'type_change_blocked');
  assert.equal(e.extra.count, 3); // text values never fit number: strings stay strings
  records.update(db, 'employee', a.id, { custom: { score: null } });
  records.update(db, 'employee', b.id, { custom: { score: null } });
  assert.equal(h.throwsHttp(() => fields.update(db, 'employee', f.id, { type: 'number' }), 409).extra.count, 1);
  const c = db.prepare("SELECT id FROM employees WHERE json_extract(custom, '$.score') = '7'").get();
  records.update(db, 'employee', c.id, { custom: { score: null } });
  assert.equal(fields.update(db, 'employee', f.id, { type: 'number' }).type, 'number');
  assert.equal(fields.update(db, 'employee', f.id, { type: 'text' }).type, 'text');
  db.close();
});

test('6. select: option rename rewrites records; in-use removal 409; replaceWith works', () => {
  const db = h.newDb();
  const f = fields.create(db, 'employee', { label: 'Grade', type: 'select', options: ['A', 'B', 'C'] });
  const wa = mkEmployee(db, { custom: { grade: 'A' } });
  const wb = mkEmployee(db, { custom: { grade: 'B' } });
  const wc = mkEmployee(db, { custom: { grade: 'C' } });
  const upd = (b) => fields.update(db, 'employee', f.id, b);
  const grade = (w) => records.get(db, 'employee', w.id).custom.grade;

  upd({ optionRenames: { A: 'Alpha' } });
  assert.deepEqual(upd({}).options, ['Alpha', 'B', 'C']);
  assert.equal(grade(wa), 'Alpha');
  upd({ options: ['Alpha', 'Beta', 'C'], optionRenames: { B: 'Beta' } });
  assert.equal(grade(wb), 'Beta');

  const e = h.throwsHttp(() => upd({ options: ['Alpha', 'Beta'] }), 409, 'option_in_use');
  assert.equal(e.extra.count, 1);
  assert.equal(grade(wc), 'C'); // refused: nothing changed
  assert.deepEqual(upd({}).options, ['Alpha', 'Beta', 'C']);

  h.throwsHttp(() => upd({ options: ['Alpha', 'Beta'], replaceWith: 'Zeta' }), 400);
  upd({ options: ['Alpha', 'Beta'], replaceWith: 'Beta' });
  assert.equal(grade(wc), 'Beta');
  upd({ options: ['Alpha'], replaceWith: null });
  assert.equal(grade(wb), null);
  assert.equal(grade(wa), 'Alpha');
  db.close();
});

test('7. archive hides the field from schema and list but keeps values; restore brings them back', () => {
  const db = h.newDb();
  const f = fields.create(db, 'employee', { label: 'Badge', type: 'text' });
  const w = mkEmployee(db, { custom: { badge: 'B7' } });
  fields.setArchived(db, 'employee', f.id, true);
  assert.ok(!fields.schema(db, 'employee').custom.some(x => x.key === 'badge'));
  assert.ok(!fields.list(db, 'employee', false).some(x => x.key === 'badge'));
  assert.ok(fields.list(db, 'employee', true).some(x => x.key === 'badge'));
  assert.equal(records.get(db, 'employee', w.id).custom.badge, undefined);
  assert.equal(records.get(db, 'employee', w.id, { includeArchived: true }).custom.badge, 'B7');
  assert.equal(db.prepare('SELECT json_extract(custom, \'$.badge\') b FROM employees WHERE id = ?').get(w.id).b, 'B7');
  fields.setArchived(db, 'employee', f.id, false);
  assert.equal(records.get(db, 'employee', w.id).custom.badge, 'B7');
  assert.ok(fields.schema(db, 'employee').custom.some(x => x.key === 'badge'));
  // reorder + sections
  const g = fields.create(db, 'employee', { label: 'Other', type: 'text', section: 'Extra' });
  const order = fields.list(db, 'employee', false).map(x => x.id).reverse();
  fields.reorder(db, 'employee', order);
  assert.deepEqual(fields.list(db, 'employee', false).map(x => x.id), order);
  assert.ok(fields.schema(db, 'employee').sections.includes('Extra'));
  assert.ok(g.id);
  db.close();
});
