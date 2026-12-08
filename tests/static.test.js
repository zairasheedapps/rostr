'use strict';
const { cleanup } = require('./helpers');
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { start } = require('../server/main');

// Raw request: helpers.call() parses JSON, and raw paths keep '..' and %-escapes as sent.
function raw(port, method, path, headers = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method, path, headers, agent: false }, (res) => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
    });
    req.on('error', reject);
    req.end();
  });
}

let srv, port;
test.before(async () => { srv = await start({ port: 0, dir: require('node:path').join(process.env.ROSTR_DATA, 'static') }); port = srv.port; });
test.after(() => { srv.server.close(); srv.app.close(); cleanup(); });

test('/ serves index.html before setup, without a session', async () => {
  const r = await raw(port, 'GET', '/');
  assert.equal(r.status, 200);
  assert.equal(r.headers['content-type'], 'text/html; charset=utf-8');
  assert.equal(r.headers['x-content-type-options'], 'nosniff');
  assert.match(r.body.toString(), /<title>Rostr<\/title>/);
});

test('content types match the file', async () => {
  for (const [p, type] of [
    ['/css/rostr.css', 'text/css; charset=utf-8'], ['/js/app.js', 'text/javascript; charset=utf-8'],
    ['/logo.svg', 'image/svg+xml'], ['/fonts/DMSans-latin-wght.woff2', 'font/woff2'], ['/fonts/OFL.txt', 'text/plain; charset=utf-8'],
  ]) {
    const r = await raw(port, 'GET', p);
    assert.equal(r.status, 200, p);
    assert.equal(r.headers['content-type'], type, p);
    assert.equal(Number(r.headers['content-length']), r.body.length, p);
  }
});

test('HEAD sends headers only', async () => {
  const r = await raw(port, 'HEAD', '/index.html');
  assert.equal(r.status, 200);
  assert.ok(Number(r.headers['content-length']) > 0);
  assert.equal(r.body.length, 0);
});

test('no path traversal, no streams, no directories, no unknown types', async () => {
  for (const p of [
    '/../package.json', '/..%2fpackage.json', '/css/..%2f..%2fpackage.json', '/..%5cserver%5cauth.js', '/%2e%2e/server/api.js',
    '/css/%2e%2e%5c%2e%2e%5cserver%5capi.js', '/index.html%00', '/index.html::$DATA', '/css', '/css/', '/fonts/', '/nope.html',
    '/js/app.js.map', '/../server/api.js',
  ]) {
    const r = await raw(port, 'GET', p);
    assert.ok([404, 400].includes(r.status), `${p} -> ${r.status}`);
    assert.doesNotMatch(r.body.toString(), /use strict|"name": "rostr"/, p);
  }
  assert.equal((await raw(port, 'GET', '/%E0%A4%A')).status, 400); // bad encoding
});

test('the Host check covers static files too', async () => {
  const r = await raw(port, 'GET', '/', { host: 'evil.example:80' });
  assert.equal(r.status, 403);
});

test('writes to page paths are not served; /api is unchanged', async () => {
  assert.equal((await raw(port, 'POST', '/index.html', { 'content-type': 'application/json' })).status, 404);
  const s = await raw(port, 'GET', '/api/setup');
  assert.equal(s.status, 200);
  assert.equal(JSON.parse(s.body).needs_setup, true);
  const me = await raw(port, 'GET', '/api/me');
  assert.equal(me.status, 409); // setup_required, as before
  const nf = await raw(port, 'GET', '/api/nope/1/2/3');
  assert.equal(nf.status, 404);
  assert.equal(nf.headers['content-type'], 'application/json; charset=utf-8');
  assert.equal((await raw(port, 'GET', '/api')).headers['content-type'], 'application/json; charset=utf-8');
});
