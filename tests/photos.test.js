'use strict';
process.env.ROSTR_TODAY = '2026-03-10';
const h = require('./helpers');
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { start } = require('../server/main');
const att = require('../server/attendance');

let srv, app, port;
before(async () => { ({ server: srv, app, port } = await start({ port: 0, dir: h.newDir() })); await h.setup(port); });
after(() => { srv.closeAllConnections(); srv.close(); app.close(); h.cleanup(); });

const req = (m, u, b) => h.call(port, m, u, b);
// A 1x1 PNG.
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

test('photo: upload, read back, shown on the employee and the daily log, replace and remove', async () => {
  const e = (await req('POST', '/api/employees', { staff_id: 'F1', name: 'Faye Photo' })).json;
  assert.equal(e.photo_at, null);
  assert.equal((await req('GET', `/api/employees/${e.id}/photo`)).status, 404);

  const up = await req('PUT', `/api/employees/${e.id}/photo`, { data: 'data:image/png;base64,' + PNG });
  assert.equal(up.status, 200, JSON.stringify(up.json));
  const got = await h.raw(port, `/api/employees/${e.id}/photo`);
  assert.equal(got.status, 200);
  assert.equal(got.headers['content-type'], 'image/png');
  assert.equal(got.headers['content-disposition'], undefined); // shown in the page, not downloaded
  assert.ok(got.body.equals(Buffer.from(PNG, 'base64')));
  assert.equal((await req('GET', `/api/employees/${e.id}`)).json.photo_at, up.json.photo_at);
  const row = att.dailyLog(app.db, new URLSearchParams({ date: '2026-03-10' })).rows.find(r => r.employee.id === e.id);
  assert.equal(row.employee.photo_at, up.json.photo_at);

  const del = await req('DELETE', `/api/employees/${e.id}/photo`);
  assert.equal(del.status, 200);
  assert.equal((await req('GET', `/api/employees/${e.id}/photo`)).status, 404);
  assert.equal((await req('GET', `/api/employees/${e.id}`)).json.photo_at, null);
});

test('photo: refuses what is not a picture, too large, or an unknown employee', async () => {
  const e = (await req('POST', '/api/employees', { staff_id: 'F2', name: 'Gus Guard' })).json;
  const put = (data, id = e.id) => req('PUT', `/api/employees/${id}/photo`, { data });
  assert.equal((await put(Buffer.from('<svg onload=alert(1)>').toString('base64'))).json.code, 'bad_photo');
  assert.equal((await put('not base64 at all!')).json.code, 'bad_photo');
  assert.equal((await put(undefined)).json.code, 'bad_photo');
  const big = Buffer.concat([Buffer.from([0xFF, 0xD8, 0xFF]), Buffer.alloc(610 * 1024)]).toString('base64');
  assert.equal((await put(big)).status, 400);
  assert.equal((await put(PNG, 99999)).status, 404);
});
