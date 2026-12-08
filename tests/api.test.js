'use strict';
const h = require('./helpers');
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { start } = require('../server/main');
const { call } = h;

let srv, app, db, port;
before(async () => { ({ server: srv, app, port } = await start({ port: 0, dir: h.newDir() })); db = app.db; await h.setup(port); });
after(() => { srv.closeAllConnections(); srv.close(); app.close(); h.cleanup(); });

const req = (m, u, b, hd) => call(port, m, u, b, hd);

test('11. API smoke: one request per route, status codes', async () => {
  const ok = async (m, u, b, status) => {
    const r = await req(m, u, b);
    assert.equal(r.status, status, `${m} ${u} -> ${r.status} ${JSON.stringify(r.json)}`);
    return r.json;
  };
  const sch = await ok('GET', '/api/schema/employee', undefined, 200);
  assert.deepEqual(sch.core.map(c => c.key).slice(0, 3), ['staff_id', 'name', 'status']);
  assert.equal(sch.custom.length, 6);
  assert.deepEqual(sch.sections, ['Details']);
  await ok('GET', '/api/schema/site', undefined, 200);
  await ok('GET', '/api/schema/nobody', undefined, 404);
  assert.equal((await ok('GET', '/api/fields/employee', undefined, 200)).length, 6);

  const f = await ok('POST', '/api/fields/employee', { label: 'Age', type: 'number' }, 201);
  assert.equal(f.key, 'age');
  const f2 = await ok('POST', '/api/fields/employees', { label: 'Colour', type: 'select', options: ['red', 'blue'] }, 201);
  await ok('PATCH', `/api/fields/employee/${f.id}`, { label: 'Age (years)' }, 200);
  await ok('PATCH', `/api/fields/employee/${f.id}`, { type: 'nope' }, 400);
  await ok('PATCH', '/api/fields/employee/9999', { label: 'x' }, 404);
  await ok('POST', '/api/fields/employee/reorder', { ids: [f2.id, f.id] }, 200);
  await ok('POST', `/api/fields/employee/${f2.id}/archive`, undefined, 200);
  assert.equal((await ok('GET', '/api/fields/employee?includeArchived=1', undefined, 200)).length, 8);
  await ok('POST', `/api/fields/employee/${f2.id}/restore`, undefined, 200);

  const site = await ok('POST', '/api/site', { name: 'Yard' }, 201);
  const w = await ok('POST', '/api/employee', { staff_id: 'A1', name: 'Ali', site_id: site.id, custom: { age: 30 } }, 201);
  await ok('POST', '/api/employee', { staff_id: 'A1', name: 'Dup' }, 409);
  await ok('POST', '/api/employee', { name: 'No id' }, 400);
  assert.equal((await ok('GET', '/api/employee?f.age=30&q=ali', undefined, 200)).total, 1);
  await ok('GET', '/api/employee?sort=bad', undefined, 400);
  assert.equal((await ok('GET', `/api/employee/${w.id}`, undefined, 200)).custom.age, 30);
  await ok('GET', '/api/employee/9999', undefined, 404);
  await ok('PATCH', `/api/employee/${w.id}`, { custom: { age: 31 } }, 200);
  await ok('DELETE', `/api/site/${site.id}`, undefined, 409);
  await ok('DELETE', `/api/employee/${w.id}`, undefined, 200);
  await ok('GET', `/api/employee/${w.id}`, undefined, 404);
  await ok('POST', `/api/employee/${w.id}/restore`, undefined, 200);
  await ok('GET', '/api/sites', undefined, 200);

  assert.equal((await ok('GET', '/api/statuses', undefined, 200)).length, 4);
  const st = await ok('POST', '/api/statuses', { label: 'Absconded', group: 'inactive' }, 201);
  await ok('PATCH', `/api/statuses/${st.id}`, { color: '#f00' }, 200);
  await ok('POST', `/api/statuses/${st.id}/archive`, undefined, 200);
  await ok('POST', `/api/statuses/${st.id}/restore`, undefined, 200);

  await ok('GET', '/api/lists/positions', undefined, 200);
  await ok('GET', '/api/lists/colours', undefined, 404);
  const pv = await ok('POST', '/api/lists/positions', { value: 'Welder' }, 201);
  await ok('PATCH', `/api/lists/positions/${pv.id}`, { value: 'Welder II' }, 200);
  await ok('POST', `/api/lists/positions/${pv.id}/archive`, undefined, 200);
  await ok('POST', `/api/lists/positions/${pv.id}/restore`, undefined, 200);
  await ok('GET', '/nothing', undefined, 404);
});

test('13. request guard: wrong Host 403, foreign Origin on write 403, no Origin works', async () => {
  assert.equal((await req('GET', '/api/statuses', undefined, { host: 'evil.example' })).status, 403);
  assert.equal((await req('GET', '/api/statuses', undefined, { host: `127.0.0.1:${port + 1}` })).status, 403);
  assert.equal((await req('GET', '/api/statuses', undefined, { host: `localhost:${port}` })).status, 200);
  const body = { label: 'Guarded', group: 'working' };
  assert.equal((await req('POST', '/api/statuses', body, { origin: 'http://evil.example' })).status, 403);
  assert.equal((await req('POST', '/api/statuses', body, { origin: 'null' })).status, 403);
  assert.equal((await req('POST', '/api/statuses', body, { origin: `http://127.0.0.1:${port}` })).status, 201);
  assert.equal((await req('POST', '/api/statuses', { ...body, label: 'Guarded 2' }, { origin: `http://localhost:${port}` })).status, 201);
  assert.equal((await req('POST', '/api/statuses', { ...body, label: 'Guarded 3' })).status, 201);
  assert.equal((await req('GET', '/api/statuses', undefined, { origin: 'http://evil.example' })).status, 200); // reads carry no side effect
});

test('write rules: JSON content type, bad JSON, body limit', async () => {
  const text = await req('POST', '/api/statuses', JSON.stringify({ label: 'T', group: 'working' }), { 'content-type': 'text/plain' });
  assert.equal(text.status, 400);
  assert.equal(text.json.code, 'bad_content_type');
  const form = await req('POST', '/api/statuses', 'label=T', { 'content-type': 'application/x-www-form-urlencoded' });
  assert.equal(form.status, 400);
  assert.equal((await req('POST', '/api/statuses', '{nope')).json.code, 'bad_json');
  assert.equal((await req('POST', '/api/statuses', '[1]')).status, 400);
  const ok = await req('POST', '/api/statuses', JSON.stringify({ label: 'Charset', group: 'working' }), { 'content-type': 'application/json; charset=utf-8' });
  assert.equal(ok.status, 201);
  // Over 1 MB: the server answers 400 and drops the connection, so the client may see a reset instead.
  const big = await req('POST', '/api/statuses', JSON.stringify({ label: 'x'.repeat(1024 * 1024 + 10), group: 'working' })).catch(e => e);
  if (big instanceof Error) assert.match(big.code, /ECONNRESET|EPIPE/);
  else { assert.equal(big.status, 400); assert.equal(big.json.code, 'body_too_large'); }
  assert.equal((await req('GET', '/api/statuses')).status, 200); // server still alive
});
