'use strict';
process.env.ROSTR_TODAY = '2026-03-10';
const h = require('./helpers');
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { start } = require('../server/main');
const fields = require('../server/fields');
const records = require('../server/records');
const { dashboard } = require('../server/dashboard');
const { dayReport } = require('../server/report');
const auth = require('../server/auth');
const { build } = require('./scenario');
const { call } = h;

let srv, app, port, admin, sup;
const as = (who, m, u, b) => call(port, m, u, b, who);
before(async () => {
  ({ server: srv, app, port } = await start({ port: 0, dir: h.newDir() }));
  await h.setup(port, { lock: true });
  admin = await h.login(port);
  assert.equal((await as(admin, 'POST', '/api/users', { username: 'sup', full_name: 'Sup', role: 'supervisor', password: 'pass-sup-long' })).status, 201);
  sup = await h.login(port, 'sup', 'pass-sup-long');
});
after(() => { srv.closeAllConnections(); srv.close(); app.close(); h.cleanup(); });

test('remind_days: date fields only, 1 to 365, cleared when the type changes', () => {
  const db = h.newDb();
  const f = fields.create(db, 'employee', { label: 'Visa expiry', type: 'date', remind_days: 30 });
  assert.equal(f.remind_days, 30);
  assert.equal(fields.create(db, 'employee', { label: 'Passport expiry', type: 'date' }).remind_days, null);
  h.throwsHttp(() => fields.create(db, 'employee', { label: 'Shoe', type: 'number', remind_days: 5 }), 400);
  for (const bad of [0, 366, 2.5, '30']) h.throwsHttp(() => fields.update(db, 'employee', f.id, { remind_days: bad }), 400);
  assert.equal(fields.update(db, 'employee', f.id, { label: 'Visa ends' }).remind_days, 30); // kept when not sent
  assert.equal(fields.update(db, 'employee', f.id, { remind_days: 7 }).remind_days, 7);
  assert.equal(fields.update(db, 'employee', f.id, { remind_days: null }).remind_days, null);
  fields.update(db, 'employee', f.id, { remind_days: 10 });
  assert.equal(fields.update(db, 'employee', f.id, { type: 'text' }).remind_days, null);
  h.throwsHttp(() => fields.update(db, 'employee', f.id, { remind_days: 10 }), 400); // now a text field
  assert.equal(fields.schema(db, 'employee').custom.find(x => x.id === f.id).remind_days, null);
  db.close();
});

test('dashboard expiring: inside the window and already past; not archived fields, offboarded or deleted employees', () => {
  const db = h.newDb();
  const { W } = build(db);
  const visa = fields.create(db, 'employee', { label: 'Visa expiry', type: 'date', remind_days: 30 });
  const card = fields.create(db, 'employee', { label: 'Card expiry', type: 'date', remind_days: 5 });
  const plain = fields.create(db, 'employee', { label: 'Medical date', type: 'date' }); // no reminder
  const set = (w, o) => records.update(db, 'employee', W[w], { custom: o });
  set(1, { [visa.key]: '2026-04-09', [plain.key]: '2026-03-11' }); // D+30: the last day inside
  set(2, { [visa.key]: '2026-04-10' });                             // D+31: outside
  set(7, { [visa.key]: '2026-03-01', [card.key]: '2026-03-15' });   // 9 days past; card D+5 inside
  set(8, { [card.key]: '2026-03-16' });                             // card D+6: outside
  set(10, { [visa.key]: '2026-03-10' });                            // today
  set(13, { [visa.key]: '2026-03-12' });
  records.remove(db, 'employee', W[13]);                            // deleted: left out
  db.prepare('UPDATE employees SET custom = ? WHERE id = ?').run(JSON.stringify({ [visa.key]: '2026-03-12' }), W[11]); // offboarded: left out
  const got = (d) => d.expiring.map(x => [x.name, x.field_label, x.date, x.days_left]);
  assert.deepEqual(got(dashboard(db, new URLSearchParams())), [
    ['Employee 7', 'Visa expiry', '2026-03-01', -9],
    ['Employee 10', 'Visa expiry', '2026-03-10', 0],
    ['Employee 7', 'Card expiry', '2026-03-15', 5],
    ['Employee 1', 'Visa expiry', '2026-04-09', 30],
  ]);
  fields.setArchived(db, 'employee', visa.id, true);
  assert.deepEqual(got(dashboard(db, new URLSearchParams())), [['Employee 7', 'Card expiry', '2026-03-15', 5]]);
  db.close();
});

test('day report: plain text built on the server, flags pick the parts', () => {
  const db = h.newDb();
  build(db);
  auth.setSetting(db, 'company_name', 'Acme');
  const q = (o) => dayReport(db, new URLSearchParams(o)).text;
  // dashboard on D (see dashboard.test.js): 3 present of 8, 2 absent, 2 on leave, 3 not marked; manpower shortage 6.
  // Alpha 9 seats, 4 open (Welder 3, Rigger 1); Beta 4 seats, 2 open (Welder 2).
  assert.equal(q({}), [
    '📊 Acme, Tue 10 Mar 2026',
    '✅ Present 3 of 8',
    '❌ Absent 2 · 🌴 Leave 2',
    '📝 Not marked 3 · 🪑 Open seats 6',
    '',
    'Alpha 5/9 (Welder 3 open, Rigger 1 open)',
    'Beta 2/4 (Welder 2 open)',
  ].join('\n'));
  assert.equal(q({ totals: '0', short: '0', absent: '1' }), '📊 Acme, Tue 10 Mar 2026\n\nAlpha 5/9\nBeta 2/4\n\nAbsent: Employee 7, Employee 10');
  assert.equal(q({ date: '2026-03-06', sites: '0' }), '📊 Acme, Fri 6 Mar 2026\n🗓️ Weekly day off');
  h.throwsHttp(() => q({ date: '2026-03-11' }), 400, 'future_date');
  db.close();
});

test('report route: any signed-in role, JSON with the text', async () => {
  const r = await as(sup, 'GET', '/api/report/day');
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.match(r.json.text, /^📊 Acme, Tue 10 Mar 2026/);
  assert.equal((await call(port, 'GET', '/api/report/day')).status, 401);
});

test('sample data: manager only, empty workspace only, once; all of it made up', async () => {
  let p = (await as(sup, 'GET', '/api/getting-started')).json;
  assert.deepEqual({ ...p, users: undefined }, { sites: 0, positions: 0, employees: 0, marked_days: 0, users: undefined, empty: true, sample_data: null });
  assert.equal((await as(sup, 'POST', '/api/sample-data')).status, 403);
  const r = await as(admin, 'POST', '/api/sample-data');
  assert.equal(r.status, 201, JSON.stringify(r.json));
  assert.equal(r.json.employees, 48);
  const again = await as(admin, 'POST', '/api/sample-data');
  assert.equal(again.status, 409);
  assert.equal(again.json.code, 'not_empty');

  p = (await as(admin, 'GET', '/api/getting-started')).json;
  assert.equal(p.sites, 4); assert.equal(p.positions, 6); assert.equal(p.employees, 48); assert.equal(p.marked_days, 1);
  assert.equal(p.empty, false); assert.equal(p.sample_data, '2026-03-10');

  const list = (await as(admin, 'GET', '/api/employees?size=500')).json.items;
  assert.equal(list.length, 48);
  for (const e of list) {
    assert.match(e.staff_id, /^NW-\d{4}$/);
    assert.match(e.custom.email, /@example\.com$/);
    assert.match(e.custom.mobile, /^555-01\d\d$/);
    assert.match(e.custom.id_number, /^DEMO-\d{4}$/);
  }
  // the reminder shows right away: one card already expired, a few inside 30 days
  const dash = (await as(admin, 'GET', '/api/dashboard')).json;
  assert.ok(dash.expiring.some(x => x.days_left < 0), 'an expired card');
  assert.ok(dash.expiring.some(x => x.days_left > 0 && x.days_left <= 30), 'a card inside the window');
  assert.ok(dash.expiring.every(x => x.field_label === 'Safety card expiry'));
  assert.ok(dash.on_leave >= 2);
});

test('sample data refuses a workspace that has a site, even a deleted one', async () => {
  const s2 = await start({ port: 0, dir: h.newDir() });
  try {
    await h.setup(s2.port);
    const site = await call(s2.port, 'POST', '/api/site', { name: 'Real site' });
    assert.equal(site.status, 201);
    assert.equal((await call(s2.port, 'DELETE', `/api/site/${site.json.id}`)).status, 200);
    const r = await call(s2.port, 'POST', '/api/sample-data');
    assert.equal(r.status, 409);
    assert.equal(r.json.code, 'not_empty');
    assert.equal((await call(s2.port, 'GET', '/api/getting-started')).json.employees, 0);
  } finally { s2.server.closeAllConnections(); s2.server.close(); s2.app.close(); }
});
