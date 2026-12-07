'use strict';
const h = require('./helpers');
const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fields = require('../server/fields');
const records = require('../server/records');
const { checkValue } = require('../server/validate');
after(h.cleanup);

const mkSite = (db, name = 'S1') => records.create(db, 'site', { name });
const mkWorker = (db, extra = {}) => records.create(db, 'worker', { staff_id: 'W' + Math.random(), name: 'A', ...extra });

test('2. field create: key from label, duplicates numbered, reserved key refused', () => {
  const db = h.newDb();
  assert.equal(fields.create(db, 'worker', { label: 'Blood Group!', type: 'text' }).key, 'blood_group');
  assert.equal(fields.create(db, 'worker', { label: 'Blood group', type: 'text' }).key, 'blood_group_2');
  assert.equal(fields.create(db, 'worker', { label: 'Blood group', type: 'text' }).key, 'blood_group_3');
  assert.equal(fields.create(db, 'worker', { label: '2nd phone', type: 'phone' }).key, 'f_2nd_phone');
  assert.equal(fields.create(db, 'worker', { label: 'x'.repeat(60), type: 'text' }).key.length, 40);
  h.throwsHttp(() => fields.create(db, 'worker', { label: 'Name', type: 'text' }), 400, 'reserved_key');
  h.throwsHttp(() => fields.create(db, 'worker', { label: 'Staff ID', type: 'text' }), 400, 'reserved_key');
  h.throwsHttp(() => fields.create(db, 'site', { label: 'Active', type: 'yesno' }), 400, 'reserved_key');
  h.throwsHttp(() => fields.create(db, 'worker', { label: 'Id', type: 'text' }), 400, 'reserved_key');
  h.throwsHttp(() => fields.create(db, 'worker', { label: 'X', type: 'nope' }), 400);
  h.throwsHttp(() => fields.create(db, 'worker', { label: 'X', type: 'select' }), 400);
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
  fields.create(db, 'worker', { label: 'Age', type: 'number', required: true });
  h.throwsHttp(() => mkWorker(db), 400);
  h.throwsHttp(() => mkWorker(db, { custom: { age: null } }), 400);
  h.throwsHttp(() => mkWorker(db, { custom: { age: 'old' } }), 400);
  assert.equal(mkWorker(db, { custom: { age: 30 } }).custom.age, 30);
  db.close();
});

test('4. rename keeps the key and existing values', () => {
  const db = h.newDb();
  const f = fields.create(db, 'worker', { label: 'Licence', type: 'text' });
  const w = mkWorker(db, { custom: { licence: 'L1' } });
  const r = fields.update(db, 'worker', f.id, { label: 'Driving licence' });
  assert.equal(r.key, 'licence');
  assert.equal(r.label, 'Driving licence');
  assert.equal(records.get(db, 'worker', w.id).custom.licence, 'L1');
  db.close();
});

test('5. type-change guard: 409 with count, then success after the values are fixed', () => {
  const db = h.newDb();
  const f = fields.create(db, 'worker', { label: 'Score', type: 'text' });
  const a = mkWorker(db, { custom: { score: 'high' } });
  const b = mkWorker(db, { custom: { score: 'low' } });
  mkWorker(db, { custom: { score: '7' } });
  const e = h.throwsHttp(() => fields.update(db, 'worker', f.id, { type: 'number' }), 409, 'type_change_blocked');
  assert.equal(e.extra.count, 3); // text values never fit number: strings stay strings
  records.update(db, 'worker', a.id, { custom: { score: null } });
  records.update(db, 'worker', b.id, { custom: { score: null } });
  assert.equal(h.throwsHttp(() => fields.update(db, 'worker', f.id, { type: 'number' }), 409).extra.count, 1);
  const c = db.prepare("SELECT id FROM workers WHERE json_extract(custom, '$.score') = '7'").get();
  records.update(db, 'worker', c.id, { custom: { score: null } });
  assert.equal(fields.update(db, 'worker', f.id, { type: 'number' }).type, 'number');
  assert.equal(fields.update(db, 'worker', f.id, { type: 'text' }).type, 'text');
  db.close();
});

test('6. select: option rename rewrites records; in-use removal 409; replaceWith works', () => {
  const db = h.newDb();
  const f = fields.create(db, 'worker', { label: 'Grade', type: 'select', options: ['A', 'B', 'C'] });
  const wa = mkWorker(db, { custom: { grade: 'A' } });
  const wb = mkWorker(db, { custom: { grade: 'B' } });
  const wc = mkWorker(db, { custom: { grade: 'C' } });
  const upd = (b) => fields.update(db, 'worker', f.id, b);
  const grade = (w) => records.get(db, 'worker', w.id).custom.grade;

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
  const f = fields.create(db, 'worker', { label: 'Badge', type: 'text' });
  const w = mkWorker(db, { custom: { badge: 'B7' } });
  fields.setArchived(db, 'worker', f.id, true);
  assert.ok(!fields.schema(db, 'worker').custom.some(x => x.key === 'badge'));
  assert.ok(!fields.list(db, 'worker', false).some(x => x.key === 'badge'));
  assert.ok(fields.list(db, 'worker', true).some(x => x.key === 'badge'));
  assert.equal(records.get(db, 'worker', w.id).custom.badge, undefined);
  assert.equal(records.get(db, 'worker', w.id, { includeArchived: true }).custom.badge, 'B7');
  assert.equal(db.prepare('SELECT json_extract(custom, \'$.badge\') b FROM workers WHERE id = ?').get(w.id).b, 'B7');
  fields.setArchived(db, 'worker', f.id, false);
  assert.equal(records.get(db, 'worker', w.id).custom.badge, 'B7');
  assert.ok(fields.schema(db, 'worker').custom.some(x => x.key === 'badge'));
  // reorder + sections
  const g = fields.create(db, 'worker', { label: 'Other', type: 'text', section: 'Extra' });
  const order = fields.list(db, 'worker', false).map(x => x.id).reverse();
  fields.reorder(db, 'worker', order);
  assert.deepEqual(fields.list(db, 'worker', false).map(x => x.id), order);
  assert.ok(fields.schema(db, 'worker').sections.includes('Extra'));
  assert.ok(g.id);
  db.close();
});
