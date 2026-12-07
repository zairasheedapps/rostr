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
      res.on('end', () => resolve({ status: res.statusCode, json: text ? JSON.parse(text) : null }));
    });
    req.on('error', reject);
    req.end(data);
  });
}

module.exports = { newDir, newDb, cleanup, throwsHttp, call, root };
