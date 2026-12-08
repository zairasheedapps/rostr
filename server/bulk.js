'use strict';
// Change status or site for many employees at once, and undo it for a short time.
// Each row goes through records.update, so the same checks run and history events are written.
const crypto = require('node:crypto');
const records = require('./records');
const { tx } = require('./db');
const { httpError } = require('./validate');

const bad = (msg) => httpError(400, 'invalid_value', msg);
const KEYS = ['status', 'site_id'];
const MAX_IDS = 1000;
const UNDO_MS = 2 * 60 * 1000;

// shortcut: undo tokens live in memory, so a restart forgets them; move them to a table if undo must survive restarts.
const pending = new Map(); // token -> { db, user_id, set, rows: [{ id, old }], expires }

function sweep() { const t = Date.now(); for (const [k, v] of pending) if (v.expires <= t) pending.delete(k); }

function update(db, userId, b) {
  const { ids, set, effective_date, note, ...rest } = b;
  if (Object.keys(rest).length) throw bad(`unknown field "${Object.keys(rest)[0]}"`);
  if (!Array.isArray(ids) || !ids.length || ids.length > MAX_IDS || !ids.every(Number.isInteger)) {
    throw bad(`ids must be a list of 1 to ${MAX_IDS} employee ids`);
  }
  if (set === null || typeof set !== 'object' || Array.isArray(set) || !Object.keys(set).length) throw bad('set must name status or site_id');
  for (const k of Object.keys(set)) if (!KEYS.includes(k)) throw bad(`set can change only ${KEYS.join(' and ')}, not "${k}"`);

  const unique = [...new Set(ids)];
  const rows = tx(db, () => unique.map((id) => {
    const before = records.get(db, 'employee', id); // 404 rolls the whole change back
    const old = Object.fromEntries(Object.keys(set).map(k => [k, before[k]]));
    records.update(db, 'employee', id, { ...set, effective_date, note });
    return { id, old };
  }));

  sweep();
  const token = crypto.randomBytes(18).toString('base64url');
  const expires = Date.now() + UNDO_MS;
  pending.set(token, { db, user_id: userId, set: { ...set }, rows, expires });
  return { updated: rows.length, undo_token: token, undo_expires_at: new Date(expires).toISOString() };
}

// Puts the old values back on rows that still hold the bulk's new values; rows changed or deleted since are skipped.
function undo(db, userId, b) {
  sweep();
  const p = typeof b.token === 'string' && pending.get(b.token);
  // The db check: a restore or workspace delete swaps the database, and an old token must not write into it.
  if (!p || p.user_id !== userId || p.db !== db) throw httpError(410, 'undo_expired', 'This change can no longer be undone');
  pending.delete(b.token);
  return tx(db, () => {
    let restored = 0; const skipped = [];
    for (const { id, old } of p.rows) {
      let now;
      try { now = records.get(db, 'employee', id); } catch { skipped.push(id); continue; }
      if (!Object.keys(p.set).every(k => now[k] === p.set[k])) { skipped.push(id); continue; }
      records.update(db, 'employee', id, { ...old, note: 'Undo of a bulk change' });
      restored++;
    }
    return { restored, skipped };
  });
}

module.exports = { update, undo, UNDO_MS, pending };
