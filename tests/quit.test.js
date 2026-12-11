'use strict';
// POST /api/quit ends the app (the installer and uninstaller use it to free the exe), so it runs in a
// child process: answering OK and then exiting, even before setup is done.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { spawn } = require('node:child_process');
const h = require('./helpers');

const app = path.join(__dirname, '..', 'server', 'main.js');
function runChild(port, dir) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['-e', `
      const { start } = require(${JSON.stringify(app)});
      start({ port: ${port}, dir: ${JSON.stringify(dir)} }).then(({ port }) =>
        fetch('http://127.0.0.1:' + port + '/api/quit', { method: 'POST' })
          .then(r => r.text()).then(t => console.log(t)));`], { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (out += d));
    const timer = setTimeout(() => { child.kill(); reject(new Error(`child did not exit after quit:\n${out}`)); }, 15000);
    child.on('exit', (code) => { clearTimeout(timer); code === 0 ? resolve(out) : reject(new Error(`exit ${code}:\n${out}`)); });
  });
}

test('quit: answers {"ok":true} and the app exits, before setup', async () => {
  const out = await runChild(0, h.newDir());
  assert.match(out, /\{"ok":true\}/);
  h.cleanup();
});
