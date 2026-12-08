'use strict';
// Workspace export (zip with the database, employees.xlsx and a README) and local workspace delete.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { httpError } = require('./validate');
const { today } = require('./dates');
const exporter = require('./export');
const zip = require('./zip');
const auth = require('./auth');

const README = `Rostr workspace export

rostr.db      The whole database (SQLite). Sessions and the recovery code are removed.
employees.xlsx  The employees list as an Excel file.
README.txt    This file.

Keep this file safe: it holds your people's data and password hashes.
`;

async function exportZip(c) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rostr-export-'));
  try {
    const file = path.join(tmp, 'rostr.db');
    c.db.prepare('VACUUM INTO ?').run(file);
    const copy = new DatabaseSync(file);
    try {
      copy.exec("DELETE FROM sessions; DELETE FROM settings WHERE key = 'recovery_hash';");
      copy.exec('VACUUM'); // so deleted rows are not left in free pages
    } finally { copy.close(); }
    const xlsx = await exporter.employees(c.db, new URLSearchParams());
    const buffer = zip.write([
      { name: 'rostr.db', data: fs.readFileSync(file) },
      { name: 'employees.xlsx', data: xlsx.buffer },
      { name: 'README.txt', data: Buffer.from(README) },
    ]);
    return [200, buffer, `rostr-export-${today()}.zip`, 'application/zip'];
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
}

const two = (n) => String(n).padStart(2, '0');

async function remove(c) {
  if (c.mode !== 'local') throw httpError(501, 'not_implemented', 'Hosted workspace delete is not available yet');
  if (typeof c.body.company_name !== 'string' || c.body.company_name !== auth.getSetting(c.db, 'company_name')) {
    throw httpError(400, 'bad_company_name', 'Type the company name exactly');
  }
  await auth.confirmPassword(c, c.body.password);
  const d = new Date();
  const base = path.join(path.dirname(c.app.dir), `Rostr-deleted-${d.getFullYear()}${two(d.getMonth() + 1)}${two(d.getDate())}-${two(d.getHours())}${two(d.getMinutes())}${two(d.getSeconds())}`);
  let target = base;
  for (let n = 2; fs.existsSync(target); n++) target = `${base}-${n}`;
  c.app.replace(() => fs.renameSync(c.app.dir, target)); // nothing is erased: the moved folder is the undo
  return [200, { ok: true, moved_to: path.basename(target) }];
}

module.exports = { exportZip, remove };
