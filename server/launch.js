'use strict';
// What the Windows exe does at start (server/main.js calls this only when it is packaged):
// open the app in an Edge app window (or the default browser), and keep a log next to the data,
// because a GUI app has no console to show an error in.
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { dataDir } = require('./db');

const detach = { detached: true, stdio: 'ignore', windowsHide: true };

// Edge in app mode gives a plain window with no tabs or address bar, like a desktop app.
// If Edge isn't there, the default browser opens the page instead.
function openWindow(url) {
  const candidates = [
    path.join(process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
  ];
  const edge = candidates.find((p) => fs.existsSync(p));
  const [cmd, args] = edge ? [edge, [`--app=${url}`]] : ['cmd.exe', ['/c', 'start', '', url]];
  spawn(cmd, args, detach).unref();
}

function logFile() {
  const dir = dataDir();
  fs.mkdirSync(dir, { recursive: true });
  return path.join(dir, 'rostr.log');
}

function log(line) {
  try { fs.appendFileSync(logFile(), `${new Date().toISOString()} ${line}\n`); } catch { /* nothing can be logged if the folder is unwritable */ }
}

// Errors in a windowless exe would vanish: write them down, and show a short popup.
function crash(err) {
  log(`error: ${err && err.stack ? err.stack : err}`);
  const msg = String((err && err.message) || err).replace(/[\r\n]+/g, ' ').slice(0, 200).replace(/['%^&<>|]/g, ' ');
  try {
    spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-Command',
      `Add-Type -AssemblyName System.Windows.Forms; [System.Windows.Forms.MessageBox]::Show('Rostr could not start: ${msg}. The details are in ${logFile().replace(/['%^&<>|]/g, ' ')}', 'Rostr')`, ...[]], detach).unref();
  } catch { /* the log still has it */ }
}

module.exports = { openWindow, log, crash };
