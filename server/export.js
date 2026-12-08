'use strict';
// Excel exports. Each builder reuses the module that owns the data and only shapes rows into sheets.
const ExcelJS = require('exceljs');
const { httpError } = require('./validate');
const { today, addDays } = require('./dates');
const fields = require('./fields');
const records = require('./records');
const attendance = require('./attendance');
const manpower = require('./manpower');
const leaves = require('./leaves');
const calendar = require('./calendar');
const { openSlots } = require('./working');

// Employee core columns that go out and come back in (replacement links stay out).
const XLSX_CORE = ['staff_id', 'name', 'status', 'site_id', 'position', 'shift', 'vendor', 'joining_date', 'last_working_date'];

const date = (s) => (s ? new Date(s + 'T00:00:00Z') : null); // real date cell (UTC midnight)
const yesno = (v) => (v === null || v === undefined ? null : v ? 'Yes' : 'No');
const siteNames = (db) => new Map(db.prepare('SELECT id, name FROM sites').all().map(s => [s.id, s.name]));

// rows hold strings, numbers, Date or null. A string is always written as a string cell, never a formula.
function sheet(wb, name, headers, rows) {
  const ws = wb.addWorksheet(name);
  ws.addRow(headers).font = { bold: true };
  for (const r of rows) ws.addRow(r).eachCell((c) => { if (c.value instanceof Date) c.numFmt = 'yyyy-mm-dd'; });
  ws.views = [{ state: 'frozen', ySplit: 1 }];
  return ws;
}

async function finish(wb, name) {
  return { name, buffer: Buffer.from(await wb.xlsx.writeBuffer()) };
}

async function employees(db, qs) {
  const schema = fields.schema(db, 'employee');
  const core = XLSX_CORE.map(k => schema.core.find(d => d.key === k));
  const custom = schema.custom.filter(f => f.show_export);
  const sites = siteNames(db);
  const statusLabel = new Map(db.prepare('SELECT value, label FROM statuses').all().map(s => [s.value, s.label]));

  const page = new URLSearchParams(qs);
  page.set('size', '500');
  const items = [];
  for (let n = 1; ; n++) {
    page.set('page', String(n));
    const r = records.list(db, 'employee', page);
    items.push(...r.items);
    if (!r.items.length || items.length >= r.total) break;
  }
  const cellFor = (d, v) => {
    if (d.key === 'site_id') return sites.get(v) ?? null;
    if (d.key === 'status') return statusLabel.get(v) ?? v;
    return d.type === 'date' ? date(v) : v;
  };
  const rows = items.map(it => [
    ...core.map(d => cellFor(d, it[d.key])),
    ...custom.map(f => {
      const v = it.custom[f.key] ?? null;
      return f.type === 'date' ? date(v) : f.type === 'yesno' ? yesno(v) : v;
    }),
  ]);
  const wb = new ExcelJS.Workbook();
  sheet(wb, 'Employees', [...core.map(d => d.label), ...custom.map(f => f.label)], rows);
  return finish(wb, `employees-${today()}.xlsx`);
}

async function daily(db, qs) {
  const log = attendance.dailyLog(db, qs);
  const sites = siteNames(db);
  const schema = fields.schema(db, 'employee').core;
  const label = (k) => schema.find(d => d.key === k).label;
  const rows = log.rows.map(r => [r.employee.staff_id, r.employee.name, sites.get(r.employee.site_id) ?? null, r.employee.position, r.employee.shift, r.state, r.remark]);
  const wb = new ExcelJS.Workbook();
  sheet(wb, 'Daily log', [label('staff_id'), label('name'), label('site_id'), label('position'), label('shift'), 'State', 'Remark'], rows);
  const per = new Map();
  for (const r of log.rows) {
    const site = sites.get(r.employee.site_id) ?? '';
    if (!per.has(site)) per.set(site, { total: 0, present: 0, absent: 0, leave: 0 });
    const t = per.get(site);
    t.total++;
    if (r.state in t) t[r.state]++;
  }
  sheet(wb, 'Summary', [label('site_id'), 'Total', 'Present', 'Absent', 'Leave'], [...per].map(([s, t]) => [s, t.total, t.present, t.absent, t.leave]));
  return finish(wb, `daily-${log.date}.xlsx`);
}

const CODE = { present: 'P', absent: 'A', leave: 'L' };

async function month(db, qs) {
  const m = qs.get('month');
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(m || '')) throw httpError(400, 'invalid_value', 'month must be YYYY-MM');
  const days = [];
  for (let d = m + '-01'; d.startsWith(m); d = addDays(d, 1)) days.push(d);
  const cal = calendar.load(db);
  const sites = siteNames(db);
  const people = new Map(); // employee id -> { w, codes }
  days.forEach((D, i) => {
    for (const r of attendance.rowsFor(db, D)) {
      if (!people.has(r.employee.id)) people.set(r.employee.id, { w: r.employee, codes: Array(days.length).fill('') });
      people.get(r.employee.id).codes[i] = CODE[r.state] || (cal.off(D) ? 'O' : ''); // unmarked on a working day stays blank
    }
  });
  const site = (w) => sites.get(w.site_id) || '';
  const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
  const rows = [...people.values()]
    .sort((a, b) => cmp(site(a.w), site(b.w)) || cmp(a.w.position || '', b.w.position || '') || cmp(a.w.name, b.w.name))
    .map(({ w, codes }) => [w.staff_id, w.name, site(w) || null, w.position, ...codes,
      ...['P', 'A', 'L'].map(c => codes.filter(x => x === c).length)]);
  const wb = new ExcelJS.Workbook();
  sheet(wb, 'Month', ['ID', 'Name', 'Site', 'Position', ...days.map(d => Number(d.slice(8))), 'P', 'A', 'L'], rows);
  return finish(wb, `month-${m}.xlsx`);
}

const MP_COLS = [['Required', 'required'], ['Active', 'active'], ['On leave', 'on_leave'], ['Roster', 'roster'], ['Vacant', 'vacant'],
  ['Shortage', 'shortage'], ['To be filled', 'to_be_filled'], ['To be added', 'to_be_added'], ['Excess', 'excess'], ['Gap', 'gap']];

async function manpowerExport(db, qs) {
  const mp = manpower.manpower(db, qs);
  const sites = siteNames(db);
  const schema = fields.schema(db, 'employee').core;
  const label = (k) => schema.find(d => d.key === k).label;
  const wb = new ExcelJS.Workbook();
  sheet(wb, 'Manpower', [label('site_id'), label('position'), ...MP_COLS.map(c => c[0])], [
    ...mp.rows.map(r => [r.site, r.position, ...MP_COLS.map(c => r[c[1]])]),
    ['Total', null, ...MP_COLS.map(c => mp.total[c[1]])],
  ]);
  sheet(wb, 'Open slots', [label('staff_id'), label('name'), label('status'), label('site_id'), label('position'), label('last_working_date'), 'Days vacant'],
    openSlots(db, mp.date).map(s => [s.employee.staff_id, s.employee.name, s.employee.status, sites.get(s.site_id) ?? null, s.position, date(s.last_working_date), s.days_vacant]));
  return finish(wb, `manpower-${mp.date}.xlsx`);
}

async function leavesExport(db, qs) {
  const schema = fields.schema(db, 'employee').core;
  const label = (k) => schema.find(d => d.key === k).label;
  const wb = new ExcelJS.Workbook();
  sheet(wb, 'Leaves', [label('staff_id'), label('name'), 'Type', 'From', 'To', 'Days', 'Working days', 'Status', 'Reason'],
    leaves.list(db, qs).map(l => [l.employee_staff_id, l.employee_name, l.type, date(l.from_date), date(l.to_date), l.days, l.working_days, l.status, l.reason]));
  const from = qs.get('from'), to = qs.get('to');
  return finish(wb, `leaves${from ? '-' + from : ''}${to ? '-to-' + to : ''}.xlsx`);
}

module.exports = { employees, daily, month, manpower: manpowerExport, leaves: leavesExport, XLSX_CORE };
