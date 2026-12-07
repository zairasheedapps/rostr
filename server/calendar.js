'use strict';
// Weekly off days (settings) and holidays. Everything asks load() once and then checks dates in memory.
const { httpError, isDate } = require('./validate');
const { weekday, addDays, diffDays } = require('./dates');

const bad = (m) => httpError(400, 'invalid_value', m);

function weeklyOff(db) {
  const r = db.prepare("SELECT value FROM settings WHERE key = 'weekly_off_days'").get();
  return r ? JSON.parse(r.value) : [];
}

function setCalendar(db, b) {
  const d = b.weekly_off_days;
  if (!Array.isArray(d) || !d.every(n => Number.isInteger(n) && n >= 0 && n <= 6) || new Set(d).size !== d.length) {
    throw bad('weekly_off_days must be a list of unique numbers from 0 (Sunday) to 6 (Saturday)');
  }
  const sorted = [...d].sort((a, b2) => a - b2);
  db.prepare("INSERT INTO settings (key, value) VALUES ('weekly_off_days', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
    .run(JSON.stringify(sorted));
  return { weekly_off_days: sorted };
}
const getCalendar = (db) => ({ weekly_off_days: weeklyOff(db) });

function load(db) {
  const weekly = new Set(weeklyOff(db));
  const names = new Map(db.prepare('SELECT date, name FROM holidays').all().map(h => [h.date, h.name]));
  return { off: (d) => weekly.has(weekday(d)) || names.has(d), holidayName: (d) => names.get(d) };
}
const isOffDay = (db, d) => load(db).off(d);

function range(db, qs) {
  const from = qs.get('from'), to = qs.get('to');
  if (!isDate(from) || !isDate(to)) throw bad('from and to must be dates as YYYY-MM-DD');
  if (to < from || diffDays(from, to) > 365) throw bad('the range must be 1 to 366 days');
  const cal = load(db);
  const out = [];
  for (let d = from; d <= to; d = addDays(d, 1)) {
    const h = cal.holidayName(d);
    out.push({ date: d, off: cal.off(d), ...(h ? { holiday_name: h } : {}) });
  }
  return out;
}

// ---- holidays ----
const getHoliday = (db, id) => {
  const r = /^\d+$/.test(String(id)) && db.prepare('SELECT * FROM holidays WHERE id = ?').get(Number(id));
  if (!r) throw httpError(404, 'not_found', 'Holiday not found');
  return r;
};

function listHolidays(db, qs) {
  const year = qs.get('year');
  if (year === null) return db.prepare('SELECT * FROM holidays ORDER BY date').all();
  if (!/^\d{4}$/.test(year)) throw bad('year must be 4 digits');
  return db.prepare('SELECT * FROM holidays WHERE date >= ? AND date <= ? ORDER BY date').all(year + '-01-01', year + '-12-31');
}

function addHoliday(db, b) {
  if (!isDate(b.date)) throw bad('date must be YYYY-MM-DD');
  if (typeof b.name !== 'string' || !b.name.trim() || b.name.length > 100) throw bad('name must be text, 1 to 100 characters');
  try {
    const r = db.prepare('INSERT INTO holidays (date, name) VALUES (?, ?)').run(b.date, b.name.trim());
    return getHoliday(db, r.lastInsertRowid);
  } catch (e) {
    if (/UNIQUE constraint/.test(e.message)) throw httpError(409, 'duplicate', 'That date is already a holiday');
    throw e;
  }
}

function removeHoliday(db, id) {
  const r = getHoliday(db, id);
  db.prepare('DELETE FROM holidays WHERE id = ?').run(r.id);
  return r;
}

module.exports = { load, isOffDay, range, getCalendar, setCalendar, listHolidays, addHoliday, removeHoliday };
