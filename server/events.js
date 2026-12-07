'use strict';
// One history table per worker. Callers write events inside the transaction of the change itself.
const { day } = require('./dates');
const { httpError } = require('./validate');

const TRACKED = [['status', 'status'], ['site_id', 'site'], ['position', 'position'], ['shift', 'shift']]; // column, event type
const txt = (v) => (v === null || v === undefined ? null : String(v));

function add(db, workerId, type, from, to, effective, note) {
  db.prepare(`INSERT INTO events (worker_id, type, from_value, to_value, effective_date, note, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)`).run(workerId, type, txt(from), txt(to), effective, note || null, new Date().toISOString());
}

// A worker body may carry effective_date and note for the events it writes; they are not columns.
function splitBody(input) {
  const { effective_date, note, ...body } = input;
  if (note !== undefined && note !== null && (typeof note !== 'string' || note.length > 500)) {
    throw httpError(400, 'invalid_value', 'note: text up to 500 characters');
  }
  return { body, ev: { date: day(effective_date, 'effective_date'), note: note || null } };
}

// cols = the validated core values of this update; only real changes write an event.
function track(db, row, cols, ev) {
  for (const [col, type] of TRACKED) {
    if (col in cols && txt(cols[col]) !== txt(row[col])) add(db, row.id, type, row[col], cols[col], ev.date, ev.note);
  }
}

function list(db, workerId) {
  return db.prepare('SELECT * FROM events WHERE worker_id = ? ORDER BY id DESC').all(workerId);
}

module.exports = { add, splitBody, track, list };
