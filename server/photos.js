'use strict';
// One photo per employee, stored in the database (table photos). The page shrinks the picture before upload,
// so a photo is small; the server still checks the size and that the bytes really are a JPEG, PNG or WebP.
const { httpError } = require('./validate');
const { tx } = require('./db');

const MAX_BYTES = 600 * 1024;
const bad = (msg, code = 'bad_photo') => httpError(400, code, msg);

// The file's first bytes decide its type, never the name or the label it came with.
function sniff(buf) {
  if (buf.length > 3 && buf[0] === 0xFF && buf[1] === 0xD8 && buf[2] === 0xFF) return 'image/jpeg';
  if (buf.length > 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]))) return 'image/png';
  if (buf.length > 12 && buf.toString('latin1', 0, 4) === 'RIFF' && buf.toString('latin1', 8, 12) === 'WEBP') return 'image/webp';
  return null;
}

function employeeId(db, id) {
  const row = /^\d+$/.test(String(id)) && db.prepare('SELECT id FROM employees WHERE id = ? AND deleted_at IS NULL').get(Number(id));
  if (!row) throw httpError(404, 'not_found', 'Record not found');
  return row.id;
}

// body.data: a data URL ("data:image/jpeg;base64,...") or bare base64.
function put(db, id, body) {
  const wid = employeeId(db, id);
  if (typeof body.data !== 'string' || !body.data) throw bad('data must be the picture as base64');
  const b64 = body.data.replace(/^data:[^,]*,/, '');
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(b64)) throw bad('data is not valid base64');
  const buf = Buffer.from(b64, 'base64');
  if (buf.length > MAX_BYTES) throw bad(`The picture is larger than ${MAX_BYTES / 1024} KB`, 'photo_too_large');
  const mime = sniff(buf);
  if (!mime) throw bad('The picture must be a JPEG, PNG or WebP image');
  const now = new Date().toISOString();
  tx(db, () => {
    db.prepare(`INSERT INTO photos (employee_id, mime, data, updated_at) VALUES (?, ?, ?, ?)
      ON CONFLICT(employee_id) DO UPDATE SET mime = excluded.mime, data = excluded.data, updated_at = excluded.updated_at`).run(wid, mime, buf, now);
    db.prepare('UPDATE employees SET photo_at = ? WHERE id = ?').run(now, wid);
  });
  return { photo_at: now };
}

function get(db, id) {
  const row = /^\d+$/.test(String(id)) && db.prepare('SELECT mime, data FROM photos WHERE employee_id = ?').get(Number(id));
  if (!row) throw httpError(404, 'not_found', 'No photo');
  return { mime: row.mime, buffer: Buffer.from(row.data) };
}

function remove(db, id) {
  const wid = employeeId(db, id);
  tx(db, () => {
    db.prepare('DELETE FROM photos WHERE employee_id = ?').run(wid);
    db.prepare('UPDATE employees SET photo_at = NULL WHERE id = ?').run(wid);
  });
  return { photo_at: null };
}

module.exports = { put, get, remove, sniff, MAX_BYTES };
