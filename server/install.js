'use strict';
// The Windows app around the server (only when the exe is packaged):
//   first run  -> installs itself to %LOCALAPPDATA%\Programs\Rostr, adds Start menu + desktop shortcuts,
//                 an uninstall entry, and starts the installed copy
//   installed  -> runs the server and opens it as its own window
//   --uninstall -> removes the shortcuts and the entry, then deletes the program folder
// The data is in %LOCALAPPDATA%\Rostr (or ROSTR_DATA), never in the program folder, so uninstalling keeps it.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { execFileSync, spawn } = require('node:child_process');
const { openWindow } = require('./launch');
const { isStore } = require('./store');

const APP = 'Rostr';
const PORT = () => Number(process.env.PORT) || 8765;
const INSTALL_DIR = path.join(process.env.LOCALAPPDATA || os.homedir(), 'Programs', APP);
const INSTALLED_EXE = path.join(INSTALL_DIR, `${APP}.exe`);
const UNINSTALL_KEY = `HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\${APP}`;
const PROGRAMS = path.join(process.env.APPDATA || '', 'Microsoft', 'Windows', 'Start Menu', 'Programs');
const DESKTOP = (() => {
  // The Desktop can be moved (here: to D:), so ask Windows where it really is.
  try {
    const out = execFileSync('reg', ['query', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\Shell Folders', '/v', 'Desktop'], { windowsHide: true, encoding: 'utf8' });
    const m = out.match(/REG_SZ\s+(.+)/);
    if (m && fs.existsSync(m[1].trim())) return m[1].trim();
  } catch { /* fall back */ }
  return path.join(os.homedir(), 'Desktop');
})();
const shortcuts = () => [path.join(PROGRAMS, `${APP}.lnk`), path.join(DESKTOP, `${APP}.lnk`)];
const psq = (s) => `'${s.replace(/'/g, "''")}'`; // PowerShell single-quote escape
const ps = (cmd) => execFileSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', cmd], { windowsHide: true });
const sameFile = (a, b) => path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();

// The app has no console, so a problem shows as a popup that closes itself.
const showError = (msg) => { try { ps(`(New-Object -ComObject WScript.Shell).Popup(${psq(msg)}, 8, ${psq(APP)}, 48) | Out-Null`); } catch { /* nothing left to show it with */ } };

// Asks a running copy to quit (before reinstalling or uninstalling), so its exe can be replaced.
function quitRunning() {
  return new Promise((done) => {
    const r = http.request({ host: '127.0.0.1', port: PORT(), method: 'POST', path: '/api/quit', timeout: 1500 }, (res) => { res.resume(); res.on('end', done); });
    r.on('error', done); r.on('timeout', () => { r.destroy(); done(); });
    r.end();
  }).then(() => new Promise((r) => setTimeout(r, 800)));
}
async function copyWithRetry(from, to) {
  for (let i = 0; ; i++) {
    try { return fs.copyFileSync(from, to); } catch (e) { if (i >= 20 || !['EBUSY', 'EPERM'].includes(e.code)) throw e; await new Promise((r) => setTimeout(r, 500)); }
  }
}
function link(lnk) {
  ps(`$s=(New-Object -ComObject WScript.Shell).CreateShortcut(${psq(lnk)});$s.TargetPath=${psq(INSTALLED_EXE)};$s.WorkingDirectory=${psq(INSTALL_DIR)};$s.IconLocation=${psq(INSTALLED_EXE)};$s.Description=${psq('Rostr: manpower management')};$s.Save()`);
}

async function install() {
  await quitRunning();
  // A previous uninstall may have left a renamed copy if its delete ran late.
  fs.rmSync(`${INSTALL_DIR}.old`, { recursive: true, force: true });
  fs.mkdirSync(INSTALL_DIR, { recursive: true });
  await copyWithRetry(process.execPath, INSTALLED_EXE);
  for (const lnk of shortcuts()) link(lnk);
  const reg = (name, type, data) => execFileSync('reg', ['add', UNINSTALL_KEY, '/v', name, '/t', type, '/d', data, '/f'], { windowsHide: true });
  reg('DisplayName', 'REG_SZ', APP);
  reg('DisplayIcon', 'REG_SZ', INSTALLED_EXE);
  reg('DisplayVersion', 'REG_SZ', require('../package.json').version);
  reg('Publisher', 'REG_SZ', 'Zain Rasheed');
  reg('InstallLocation', 'REG_SZ', INSTALL_DIR);
  reg('UninstallString', 'REG_SZ', `"${INSTALLED_EXE}" --uninstall`);
  reg('NoModify', 'REG_DWORD', '1');
  reg('NoRepair', 'REG_DWORD', '1');
  spawn(INSTALLED_EXE, [], { detached: true, stdio: 'ignore', cwd: INSTALL_DIR }).unref();
}

async function uninstall() {
  await quitRunning();
  for (const lnk of shortcuts()) fs.rmSync(lnk, { force: true });
  try { execFileSync('reg', ['delete', UNINSTALL_KEY, '/f'], { windowsHide: true }); } catch { /* already gone */ }
  // This process is the installed exe, so its own file can't be deleted. Windows does allow the folder
  // to be renamed while the exe runs, so move it aside now and delete it after this process exits
  // (the data is elsewhere and is never touched).
  let target = INSTALL_DIR;
  const aside = `${INSTALL_DIR}.old`;
  try { fs.rmSync(aside, { recursive: true, force: true }); fs.renameSync(INSTALL_DIR, aside); target = aside; } catch { /* locked: retry on the original path */ }
  const script = [
    '$d = ' + psq(target),
    'for ($i = 0; $i -lt 60; $i++) { Start-Sleep -Milliseconds 500; if (-not (Test-Path $d)) { exit 0 }; Remove-Item -Recurse -Force $d -ErrorAction SilentlyContinue }',
    'exit 0',
  ].join('; ');
  spawn('powershell', ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-Command', script], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
  try { ps(`(New-Object -ComObject WScript.Shell).Popup(${psq(`${APP} was removed. Your data is kept in ${require('./db').dataDir()}.`)}, 8, ${psq(APP)}, 64) | Out-Null`); } catch { /* the app is gone either way */ }
}

// What a packaged start should do: 'uninstall', 'install' or 'run'.
// The Store copy is installed and removed by the Store, so it always just runs.
const action = ({ argv = process.argv, exe = process.execPath, installed = INSTALLED_EXE } = {}) => {
  if (isStore(exe)) return 'run';
  if (argv.includes('--uninstall')) return 'uninstall';
  if (!process.env.NO_INSTALL && !sameFile(exe, installed)) return 'install';
  return 'run';
};

// A notification-area icon while the app runs: closing the window hides it, "Quit Rostr" stops the server.
// PowerShell draws the tray icon (WinForms owns the icon until this process ends). onQuit stops the server.
function tray(onQuit) {
  const exe = isStore() ? process.execPath : INSTALLED_EXE; // the Store copy is not at INSTALLED_EXE
  const script = [
    'Add-Type -AssemblyName System.Windows.Forms,System.Drawing',
    `$i = [System.Drawing.Icon]::ExtractAssociatedIcon(${psq(exe)})`,
    '$n = New-Object System.Windows.Forms.NotifyIcon',
    '$n.Icon = $i; $n.Text = "Rostr: running"; $n.Visible = $true',
    '$m = New-Object System.Windows.Forms.ContextMenuStrip',
    '$o = $m.Items.Add("Open Rostr")',
    `$o.add_Click({ Start-Process ${psq(exe)} })`,
    '$q = $m.Items.Add("Quit Rostr")',
    `$q.add_Click({ $n.Visible = $false; $n.Dispose(); [System.Windows.Forms.Application]::Exit() })`,
    '$n.ContextMenuStrip = $m',
    '$n.add_DoubleClick({ Start-Process ' + psq(exe) + ' })',
    '[System.Windows.Forms.Application]::Run()',
    'exit 0',
  ].join('; ');
  const p = spawn('powershell', ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-Command', script], { stdio: 'ignore', windowsHide: true });
  p.on('exit', onQuit);
  // When the app quits another way (POST /api/quit from an install or uninstall), the tray goes with it.
  process.on('exit', () => { try { p.kill(); } catch { /* already gone */ } });
  return p;
}

module.exports = { action, install, uninstall, openWindow, showError, tray, INSTALLED_EXE };
