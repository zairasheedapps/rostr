'use strict';
// Date fields that warn ahead (fields.remind_days): every employee whose date is within that many days, or already past.
const { addDays, diffDays } = require('./dates');

function expiring(db, D) {
  const out = [];
  const defs = db.prepare(`SELECT key, label, remind_days FROM fields WHERE entity = 'employee' AND type = 'date'
    AND remind_days IS NOT NULL AND archived_at IS NULL ORDER BY sort, id`).all();
  const rows = db.prepare(`SELECT e.id, e.staff_id, e.name, e.site_id, json_extract(e.custom, '$.' || ?) AS d FROM employees e
    LEFT JOIN statuses s ON s.value = e.status
    WHERE e.deleted_at IS NULL AND s."group" IS NOT 'offboarded' AND json_extract(e.custom, '$.' || ?) <= ?`);
  for (const f of defs) {
    for (const r of rows.all(f.key, f.key, addDays(D, f.remind_days))) {
      out.push({ employee_id: r.id, staff_id: r.staff_id, name: r.name, site_id: r.site_id, field_key: f.key, field_label: f.label,
        date: r.d, days_left: diffDays(D, r.d), remind_days: f.remind_days });
    }
  }
  return out.sort((a, b) => a.days_left - b.days_left || a.name.localeCompare(b.name));
}

module.exports = { expiring };
