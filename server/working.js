'use strict';
// Who is working on a date, open slots, and the computed employee fields (status_since, replaced_by).
const { today, diffDays } = require('./dates');

// Working on D: group working, or offboarded until its last working date (inclusive); joined by D.
// An offboarded employee with no last working date never matches (NULL >= ? is not true).
function workingOn(db, D) {
  return db.prepare(`SELECT w.id, w.staff_id, w.name, w.site_id, w.position, w.shift, w.joining_date, w.last_working_date, w.photo_at
    FROM employees w JOIN statuses s ON s.value = w.status
    WHERE w.deleted_at IS NULL AND (w.joining_date IS NULL OR w.joining_date <= ?)
      AND ((s."group" = 'working' AND (w.last_working_date IS NULL OR w.last_working_date >= ?))
        OR (s."group" = 'offboarded' AND w.last_working_date >= ?))
    ORDER BY w.id`).all(D, D, D);
}

function extras(db, w) {
  const ev = db.prepare("SELECT effective_date FROM events WHERE employee_id = ? AND type = 'status' ORDER BY effective_date DESC, id DESC LIMIT 1").get(w.id);
  const replaced_by = db.prepare('SELECT id, name, replacement_type FROM employees WHERE replaces_id = ? AND deleted_at IS NULL ORDER BY id').all(w.id).map(r => ({ ...r }));
  return { status_since: ev ? ev.effective_date : (w.joining_date || w.created_at.slice(0, 10)), replaced_by };
}

// Offboarded, not deleted, nobody live replaces them, and not marked "no replacement needed".
function openSlots(db, D = today()) {
  const rows = db.prepare(`SELECT w.* FROM employees w JOIN statuses s ON s.value = w.status
    WHERE w.deleted_at IS NULL AND s."group" = 'offboarded' AND w.no_replacement_needed = 0
      AND NOT EXISTS (SELECT 1 FROM employees r WHERE r.replaces_id = w.id AND r.deleted_at IS NULL)
    ORDER BY w.id`).all();
  const lastStatus = db.prepare("SELECT effective_date FROM events WHERE employee_id = ? AND type = 'status' ORDER BY effective_date DESC, id DESC LIMIT 1");
  return rows.map((w) => {
    const ev = lastStatus.get(w.id);
    const since = w.last_working_date || (ev && ev.effective_date) || w.created_at.slice(0, 10); // created_at only if nothing else exists
    return {
      employee: { id: w.id, staff_id: w.staff_id, name: w.name, status: w.status },
      site_id: w.site_id, position: w.position, last_working_date: w.last_working_date,
      days_vacant: Math.max(0, diffDays(since, D)),
    };
  });
}

module.exports = { workingOn, extras, openSlots };
