'use strict';
const h = require('./helpers');
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { start } = require('../server/main');
const bulk = require('../server/bulk');
const { call } = h;

let srv, app, port, admin, sup, view;
const as = (who, m, u, b) => call(port, m, u, b, who);

before(async () => {
  ({ server: srv, app, port } = await start({ port: 0, dir: h.newDir() }));
  await h.setup(port, { lock: true });
  admin = await h.login(port);
  for (const [username, role] of [['sup', 'supervisor'], ['view', 'viewer']]) {
    const r = await as(admin, 'POST', '/api/users', { username, full_name: username, role, password: 'pass-' + username + '-long' });
    assert.equal(r.status, 201, JSON.stringify(r.json));
  }
  sup = await h.login(port, 'sup', 'pass-sup-long');
  view = await h.login(port, 'view', 'pass-view-long');
});
after(() => { srv.closeAllConnections(); srv.close(); app.close(); h.cleanup(); });

async function people(n, prefix) {
  const a = (await as(admin, 'POST', '/api/site', { name: prefix + ' A' })).json;
  const b = (await as(admin, 'POST', '/api/site', { name: prefix + ' B' })).json;
  const ids = [];
  for (let i = 0; i < n; i++) ids.push((await as(admin, 'POST', '/api/employee', { staff_id: `${prefix}${i}`, name: `P ${i}`, site_id: a.id })).json.id);
  return { a, b, ids };
}
const get = async (id) => (await as(admin, 'GET', `/api/employee/${id}`)).json;

test('bulk move: all rows change, history is written, undo puts them back once', async () => {
  const { a, b, ids } = await people(3, 'BM');
  const r = await as(sup, 'POST', '/api/employees/bulk', { ids: [...ids, ids[0]], set: { site_id: b.id, status: 'inactive' } });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.equal(r.json.updated, 3);
  assert.match(r.json.undo_token, /^[\w-]{20,}$/);
  for (const id of ids) { const e = await get(id); assert.equal(e.site_id, b.id); assert.equal(e.status, 'inactive'); }
  const listed = (await as(admin, 'GET', '/api/employees?size=500')).json.items.find(e => e.id === ids[0]);
  assert.equal(listed.status_since, (await get(ids[0])).status_since); // the list carries the same status_since as one record
  const ev = (await as(admin, 'GET', `/api/employees/${ids[0]}/events`)).json;
  assert.deepEqual(ev.slice(0, 2).map(e => e.type).sort(), ['site', 'status']);

  // another user cannot use the token
  assert.equal((await as(admin, 'POST', '/api/employees/bulk/undo', { token: r.json.undo_token })).status, 410);
  const u = await as(sup, 'POST', '/api/employees/bulk/undo', { token: r.json.undo_token });
  assert.equal(u.status, 200, JSON.stringify(u.json));
  assert.deepEqual(u.json, { restored: 3, skipped: [] });
  for (const id of ids) { const e = await get(id); assert.equal(e.site_id, a.id); assert.equal(e.status, 'active'); }
  assert.equal((await as(admin, 'GET', `/api/employees/${ids[0]}/events`)).json[0].note, 'Undo of a bulk change');
  // single use
  assert.equal((await as(sup, 'POST', '/api/employees/bulk/undo', { token: r.json.undo_token })).status, 410);
});

test('bulk: one unknown id rolls the whole change back; bad bodies are 400; viewer is 403', async () => {
  const { a, b, ids } = await people(2, 'BR');
  assert.equal((await as(admin, 'POST', '/api/employees/bulk', { ids: [...ids, 999999], set: { site_id: b.id } })).status, 404);
  for (const id of ids) assert.equal((await get(id)).site_id, a.id);
  assert.equal((await as(admin, 'POST', '/api/employees/bulk', { ids, set: { site_id: 999999 } })).status, 400);
  for (const body of [{ ids, set: { name: 'x' } }, { ids, set: {} }, { ids: [], set: { status: 'active' } }, { ids: ['1'], set: { status: 'active' } }, { ids, set: { status: 'active' }, extra: 1 }]) {
    assert.equal((await as(admin, 'POST', '/api/employees/bulk', body)).status, 400, JSON.stringify(body));
  }
  assert.equal((await as(view, 'POST', '/api/employees/bulk', { ids, set: { status: 'inactive' } })).status, 403);
  assert.equal((await as(view, 'POST', '/api/employees/bulk/undo', { token: 'x' })).status, 403);
});

test('undo skips rows changed or deleted since, and expires', async () => {
  const { a, b, ids } = await people(3, 'BS');
  const r = (await as(admin, 'POST', '/api/employees/bulk', { ids, set: { site_id: b.id } })).json;
  await as(admin, 'PATCH', `/api/employee/${ids[0]}`, { site_id: a.id });  // changed by hand since
  await as(admin, 'DELETE', `/api/employee/${ids[1]}`);                     // deleted since
  const u = (await as(admin, 'POST', '/api/employees/bulk/undo', { token: r.undo_token })).json;
  assert.deepEqual(u, { restored: 1, skipped: [ids[0], ids[1]] });
  assert.equal((await get(ids[2])).site_id, a.id);

  const r2 = (await as(admin, 'POST', '/api/employees/bulk', { ids: [ids[2]], set: { status: 'inactive' } })).json;
  bulk.pending.get(r2.undo_token).expires = Date.now() - 1; // as if UNDO_MS had passed
  assert.equal((await as(admin, 'POST', '/api/employees/bulk/undo', { token: r2.undo_token })).status, 410);
  assert.equal((await get(ids[2])).status, 'inactive');
});

test('saved views: per user, validated, 404 for another user', async () => {
  const q = { q: 'lopez', status: 'active', filters: { site_id: 1 }, columns: ['mobile'] };
  const v = await as(sup, 'POST', '/api/views', { name: 'My crew', entity: 'employee', query: q });
  assert.equal(v.status, 201, JSON.stringify(v.json));
  assert.deepEqual(v.json.query, q);
  assert.equal((await as(sup, 'POST', '/api/views', { name: 'My crew', query: {} })).status, 409);
  assert.equal((await as(admin, 'POST', '/api/views', { name: 'My crew', query: {} })).status, 201); // same name, other user: fine
  assert.equal((await as(view, 'POST', '/api/views', { name: 'Viewer view', query: {} })).status, 201);

  assert.deepEqual((await as(sup, 'GET', '/api/views?entity=employee')).json.map(x => x.name), ['My crew']);
  assert.deepEqual((await as(view, 'GET', '/api/views')).json.map(x => x.name), ['Viewer view']);

  for (const body of [{ name: '', query: {} }, { name: 'x'.repeat(61), query: {} }, { name: 'a', query: [] }, { name: 'a', query: { big: 'x'.repeat(5000) } },
    { name: 'a', query: {}, entity: 'nope' }, { name: 'a', query: {}, other: 1 }]) {
    assert.equal((await as(sup, 'POST', '/api/views', body)).status, 400, JSON.stringify(body).slice(0, 80));
  }

  assert.equal((await as(admin, 'PATCH', `/api/views/${v.json.id}`, { name: 'Stolen' })).status, 404);
  assert.equal((await as(admin, 'DELETE', `/api/views/${v.json.id}`)).status, 404);
  const p = await as(sup, 'PATCH', `/api/views/${v.json.id}`, { name: 'Harbor crew' });
  assert.equal(p.json.name, 'Harbor crew');
  assert.deepEqual(p.json.query, q);
  assert.equal((await as(sup, 'DELETE', `/api/views/${v.json.id}`)).status, 200);
  assert.deepEqual((await as(sup, 'GET', '/api/views')).json, []);
  assert.equal((await call(port, 'GET', '/api/views')).status, 401);
});
