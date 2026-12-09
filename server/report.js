'use strict';
// The day's report as plain text, for the person to copy or print. Rostr sends it nowhere.
const { day, weekday } = require('./dates');
const { dashboard } = require('./dashboard');
const manpower = require('./manpower');
const attendance = require('./attendance');
const calendar = require('./calendar');
const auth = require('./auth');

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const longDate = (d) => `${DAYS[weekday(d)]} ${Number(d.slice(8))} ${MONTHS[Number(d.slice(5, 7)) - 1]} ${d.slice(0, 4)}`;

// Query flags (1 or 0): totals, sites, short (positions with open seats, inside the site line), absent (names). Defaults: 1, 1, 1, 0.
function dayReport(db, qs) {
  const D = day(qs.get('date'));
  const on = (k, dflt) => (qs.has(k) ? qs.get(k) === '1' : dflt);
  const dash = dashboard(db, new URLSearchParams({ date: D }));
  const mp = manpower.compute(db, D);
  const lines = [`📊 ${auth.getSetting(db, 'company_name') || 'Rostr'}, ${longDate(D)}`];
  const cal = calendar.load(db);

  if (on('totals', true)) {
    if (cal.off(D)) lines.push(`🗓️ ${cal.holidayName(D) ? 'Holiday: ' + cal.holidayName(D) : 'Weekly day off'}`);
    else {
      lines.push(`✅ Present ${dash.present} of ${dash.expected}`);
      lines.push(`❌ Absent ${dash.absent} · 🌴 Leave ${dash.on_leave}`);
      lines.push(`📝 Not marked ${dash.unmarked} · 🪑 Open seats ${mp.total.shortage}`);
    }
  }
  if (on('sites', true) && mp.site_totals.length) {
    lines.push('');
    for (const s of mp.site_totals) {
      const short = on('short', true) ? mp.rows.filter(r => r.site_id === s.site_id && r.shortage).map(r => `${r.position} ${r.shortage} open`) : [];
      const count = s.required ? `${s.required - s.shortage}/${s.required}` : `${s.roster} ${s.roster === 1 ? 'person' : 'people'}`;
      lines.push(`${s.site} ${count}${short.length ? ` (${short.join(', ')})` : ''}`);
    }
  }
  if (on('absent', false)) {
    const absent = attendance.rowsFor(db, D).filter(r => r.state === 'absent');
    lines.push('', absent.length ? `Absent: ${absent.map(r => r.employee.name + (r.remark ? ` (${r.remark})` : '')).join(', ')}` : 'Absent: nobody');
  }
  return { date: D, text: lines.join('\n') };
}

module.exports = { dayReport };
