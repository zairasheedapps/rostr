'use strict';
require('../server/warn'); // first: hide node:sqlite's experimental warning
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const assert = require('node:assert/strict');

// Each test file calls this once: its own temp ROSTR_DATA, removed in cleanup().
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rostr-test-'));
process.env.ROSTR_DATA = root;
const { open } = require('../server/db');

let n = 0;
const newDir = () => path.join(root, 'db' + n++);
const opened = [];
const newDb = () => { const db = open(newDir()); opened.push(db); return db; };
const cleanup = () => {
  for (const db of opened) { try { db.close(); } catch { /* already closed */ } }
  fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 });
};

// Runs fn and checks it throws an HttpError with this status (and code, if given); returns the error.
function throwsHttp(fn, status, code) {
  try { fn(); } catch (e) {
    assert.equal(e.status, status, `expected ${status}, got ${e.status}: ${e.message}`);
    if (code) assert.equal(e.code, code);
    return e;
  }
  assert.fail(`expected HTTP ${status}, nothing was thrown`);
}

function call(port, method, url, body, headers = {}) {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? undefined : (typeof body === 'string' ? body : JSON.stringify(body));
    const h = { ...headers };
    if (data !== undefined && !('content-type' in h)) h['content-type'] = 'application/json';
    const req = http.request({ host: '127.0.0.1', port, method, path: url, headers: h, agent: false }, (res) => {
      let text = '';
      res.on('data', c => (text += c));
      res.on('end', () => resolve({ status: res.statusCode, json: text ? JSON.parse(text) : null, headers: res.headers }));
    });
    req.on('error', reject);
    req.end(data);
  });
}

const ADMIN = { username: 'admin', full_name: 'Admin User', password: 'correct horse battery' };
// The only way tests reach a working state: POST /api/setup (lock off, local mode), or pass { lock: true } and log in.
async function setup(port, extra = {}) {
  const r = await call(port, 'POST', '/api/setup', { company_name: 'Acme', weekly_off_days: [], admin: ADMIN, lock: false, ...extra });
  assert.equal(r.status, 201, JSON.stringify(r.json));
  return r.json;
}

// Logs in and returns the request headers that carry the session cookie.
async function login(port, username = ADMIN.username, password = ADMIN.password) {
  const r = await call(port, 'POST', '/api/login', { username, password });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  return { cookie: r.headers['set-cookie'][0].split(';')[0] };
}

// A GET that returns the body as a Buffer (downloads).
function raw(port, url, headers = {}) {
  return new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port, path: url, headers, agent: false }, (res) => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
    }).on('error', reject);
  });
}

module.exports = { login, raw, ADMIN, setup, newDir, newDb, cleanup, throwsHttp, call, root };
