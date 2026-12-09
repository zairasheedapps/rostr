'use strict';
// Runs the real swap.cmd end to end with production spawn options (cmd.exe /c, detached, stdio ignored, hidden).
// Stand-ins: "Rostr.exe" is a copy of node.exe that lives 3 s; the "new" exe is a copy of whoami.exe.
// Checks: nothing moves while the old process runs, then Rostr.old.exe is the old exe and Rostr.exe the new one.
// Run: node scripts/swap-check.js (Windows only). Not part of `npm test`: it takes a few seconds and starts processes.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { swapScript } = require('../server/updates');

(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rostr-swap-'));
  const exe = path.join(tmp, 'Rostr.exe'), next = path.join(tmp, 'updates', 'Rostr-9.0.0.exe');
  fs.mkdirSync(path.dirname(next));
  fs.copyFileSync(process.execPath, exe);
  fs.copyFileSync(path.join(process.env.SystemRoot, 'System32', 'whoami.exe'), next);
  const oldSize = fs.statSync(exe).size, newSize = fs.statSync(next).size;

  const old = spawn(exe, ['-e', 'setTimeout(() => {}, 3000)'], { stdio: 'ignore' });
  let ended = 0; old.on('exit', () => { ended = Date.now(); });
  const script = path.join(tmp, 'updates', 'swap.cmd');
  fs.writeFileSync(script, swapScript({ pid: old.pid, exe, next }));
  const t0 = Date.now();
  spawn('cmd.exe', ['/c', script], { detached: true, stdio: 'ignore', windowsHide: true }).unref();

  const oldExe = exe.replace(/\.exe$/, '.old.exe');
  let movedAt = 0;
  while (Date.now() - t0 < 20000) {
    if (!movedAt && fs.existsSync(oldExe)) movedAt = Date.now();
    if (movedAt && fs.existsSync(exe) && fs.statSync(exe).size === newSize) break;
    await new Promise(r => setTimeout(r, 100));
  }
  assert.ok(movedAt, 'Rostr.old.exe was never made');
  assert.ok(ended && movedAt >= ended, `moved at +${movedAt - t0} ms, before the old process ended at +${ended - t0} ms`);
  assert.equal(fs.statSync(oldExe).size, oldSize, 'Rostr.old.exe is the old exe');
  assert.equal(fs.statSync(exe).size, newSize, 'Rostr.exe is the new exe');
  assert.ok(!fs.existsSync(next), 'the download was moved, not copied');
  console.log(`swap check passed: old process ended at +${ended - t0} ms, swap at +${movedAt - t0} ms`);
  await new Promise(r => setTimeout(r, 1500)); // let the started stand-in finish before cleanup
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5 });
})().catch((e) => { console.error(e); process.exit(1); });
