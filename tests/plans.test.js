'use strict';
process.env.ROSTR_TODAY = '2026-03-10';
const h = require('./helpers');
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { start } = require('../server/main');

let srv, app, port;
before(async () => { ({ server: srv, app, port } = await start({ port: 0, dir: h.newDir() })); await h.setup(port); });
after(() => { srv.closeAllConnections(); srv.close(); app.close(); h.cleanup(); process.env.ROSTR_TODAY = '2026-03-10'; });

const req = (m, u, b) => h.call(port, m, u, b);

test('plans: a site move and a status change wait for their day, then apply with that effective date', async () => {
  const a = (await req('POST', '/api/sites', { name: 'Plan A' })).json, b = (await req('POST', '/api/sites', { name: 'Plan B' })).json;
  const e = (await req('POST', '/api/employees', { staff_id: 'P1', name: 'Pia Plan', site_id: a.id })).json;
  const move = await req('POST', `/api/employees/${e.id}/plans`, { kind: 'site', value: b.id, date: '2026-03-15', note: 'New project' });
  assert.equal(move.status, 201, JSON.stringify(move.json));
  const st = await req('POST', `/api/employees/${e.id}/plans`, { kind: 'status', value: 'inactive', date: '2026-03-20' });
  assert.equal(st.status, 201);
  assert.deepEqual((await req('GET', `/api/employees/${e.id}/plans`)).json.items.map(p => [p.kind, p.date]), [['site', '2026-03-15'], ['status', '2026-03-20']]);
  assert.equal((await req('GET', `/api/employees/${e.id}`)).json.site_id, a.id, 'nothing changes before the day');

  process.env.ROSTR_TODAY = '2026-03-16';
  const now = (await req('GET', `/api/employees/${e.id}`)).json; // the first request after the day applies it
  assert.equal(now.site_id, b.id);
  assert.equal(now.status, 'active');
  const ev = app.db.prepare("SELECT effective_date, note FROM events WHERE employee_id = ? AND type = 'site'").get(e.id);
  assert.deepEqual({ ...ev }, { effective_date: '2026-03-15', note: 'New project' });
  assert.deepEqual((await req('GET', `/api/employees/${e.id}/plans`)).json.items.map(p => p.kind), ['status']);

  // cancel, undo the cancel, cancel again: it never applies
  assert.equal((await req('POST', `/api/plans/${st.json.id}/cancel`)).status, 200);
  assert.equal((await req('POST', `/api/plans/${st.json.id}/restore`)).status, 200);
  assert.equal((await req('POST', `/api/plans/${st.json.id}/cancel`)).status, 200);
  process.env.ROSTR_TODAY = '2026-03-25';
  assert.equal((await req('GET', `/api/employees/${e.id}`)).json.status, 'active');
  assert.equal((await req('POST', `/api/plans/${st.json.id}/cancel`)).status, 409);
});

test('plans: today applies at once; bad plans are refused; a plan that can no longer apply fails without blocking', async () => {
  process.env.ROSTR_TODAY = '2026-04-01';
  const a = (await req('POST', '/api/sites', { name: 'Gone Soon' })).json, home = (await req('POST', '/api/sites', { name: 'Home' })).json;
  const e = (await req('POST', '/api/employees', { staff_id: 'P2', name: 'Quin Now', site_id: home.id })).json;
  const today = (await req('POST', `/api/employees/${e.id}/plans`, { kind: 'status', value: 'inactive', date: '2026-04-01' })).json;
  assert.equal(today.result, 'done');
  assert.equal((await req('GET', `/api/employees/${e.id}`)).json.status, 'inactive');

  const bad = async (body, status = 400) => assert.equal((await req('POST', `/api/employees/${e.id}/plans`, body)).status, status, JSON.stringify(body));
  await bad({ kind: 'site', value: 99999, date: '2026-05-01' });
  await bad({ kind: 'site', value: home.id, date: '2026-05-01' }); // already there
  await bad({ kind: 'status', value: 'resigned', date: '2026-05-01' }); // offboarding goes through a last working day
  await bad({ kind: 'status', value: 'nope', date: '2026-05-01' });
  await bad({ kind: 'pay', value: 1, date: '2026-05-01' });
  await bad({ kind: 'status', value: 'active', date: '1 May' });
  assert.equal((await req('POST', '/api/employees/99999/plans', { kind: 'status', value: 'active', date: '2026-05-01' })).status, 404);
  await req('POST', `/api/employees/${e.id}/plans`, { kind: 'status', value: 'active', date: '2026-05-01' });
  await bad({ kind: 'status', value: 'active', date: '2026-05-01' }, 409); // same kind on the same day

  const p = (await req('POST', `/api/employees/${e.id}/plans`, { kind: 'site', value: a.id, date: '2026-05-01' })).json;
  assert.equal((await req('DELETE', `/api/sites/${a.id}`)).status, 200);
  process.env.ROSTR_TODAY = '2026-05-02';
  const after = (await req('GET', `/api/employees/${e.id}`)).json;
  assert.equal(after.status, 'active', 'the other plan still applied');
  assert.equal(after.site_id, home.id);
  assert.match(app.db.prepare('SELECT result FROM plans WHERE id = ?').get(p.id).result, /^failed: /);
});
