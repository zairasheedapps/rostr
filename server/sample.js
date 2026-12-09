'use strict';
// Sample data: a made-up company (Northwind Builders) to try Rostr with. Every name, number and email is invented:
// phones are 555-01xx, emails @example.com, ID numbers start with DEMO-. Only a manager, only on an empty workspace.
const { tx } = require('./db');
const { httpError } = require('./validate');
const { today, addDays } = require('./dates');
const records = require('./records');
const lists = require('./lists');
const fields = require('./fields');
const leaves = require('./leaves');
const manpower = require('./manpower');
const attendance = require('./attendance');
const calendar = require('./calendar');
const auth = require('./auth');

const SITES = ['Harbor Tower', 'Riverside Mall', 'Airport Cargo', 'Depot North'];
const POSITIONS = ['Electrician', 'Mason', 'Driver', 'Supervisor', 'Security', 'Helper'];
const FIRST = ['Maria', 'Elena', 'Daniel', 'Lucas', 'Priya', 'Tom', 'Aisha', 'Kenji', 'Sofia', 'Omar', 'Grace', 'Ivan', 'Nora', 'Pedro', 'Hana', 'Samuel'];
const LAST = ['Lopez', 'Petrova', 'Okafor', 'Silva', 'Nair', 'Becker', 'Mensah', 'Tanaka', 'Rossi', 'Haddad', 'Kim', 'Novak', 'Berg', 'Costa', 'Sato', 'Adeyemi'];
const COUNT = 48;
const pad = (n, w = 2) => String(n).padStart(w, '0');
const count = (db, table) => db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n;

function load(db) {
  return tx(db, () => {
    // deleted rows count too: "empty" means nothing was ever added
    if (count(db, 'employees') || count(db, 'sites')) throw httpError(409, 'not_empty', 'Sample data can only be loaded into an empty workspace');
    const D = today();
    const sites = SITES.map(name => records.create(db, 'site', { name }).id);
    const have = new Set(lists.listValues(db, 'positions', true).map(v => v.value));
    for (const value of POSITIONS) if (!have.has(value)) lists.addValue(db, 'positions', { value });
    const safety = fields.create(db, 'employee', { label: 'Safety card expiry', type: 'date', show_list: true, remind_days: 30 });

    const status = (i) => (i % 13 === 5 ? 'inactive' : i % 11 === 7 ? 'resigned' : 'active');
    // Safety cards: most far ahead, a few inside the 30 days, one already expired.
    const expiry = (i) => (i === 3 ? addDays(D, -4) : i % 12 === 1 ? addDays(D, 6 + i) : addDays(D, 90 + i * 7));
    const ids = {};
    for (let i = 0; i < COUNT; i++) {
      const first = FIRST[i % 16], last = LAST[(i + Math.floor(i / 16) * 3) % 16];
      const s = status(i);
      ids[`${first} ${last}`] = records.create(db, 'employee', {
        staff_id: `NW-${1001 + i}`, name: `${first} ${last}`, status: s, site_id: sites[i % 4], position: POSITIONS[i % 6],
        joining_date: `202${2 + (i % 4)}-${pad(1 + (i % 12))}-${pad(1 + (i % 27))}`,
        last_working_date: s === 'resigned' ? addDays(D, -10 - i) : null,
        custom: { mobile: `555-01${pad(i)}`, email: `${first}.${last}${i}@example.com`.toLowerCase(), id_number: `DEMO-${pad(i + 1, 4)}`, [safety.key]: expiry(i) },
      }).id;
    }
    const leave = (name, type, from, to) => leaves.create(db, { employee_id: ids[name], type, from_date: addDays(D, from), to_date: addDays(D, to) });
    leave('Daniel Okafor', 'Annual', 0, 4);
    leave('Maria Lopez', 'Annual', -1, 2);
    leave('Tom Becker', 'Sick', -1, 0);
    leave('Priya Nair', 'Unpaid', 12, 16);

    // Seats around the real roster: some short, some exact, some above the plan.
    const mp = manpower.compute(db, D);
    let k = 0;
    for (const site_id of sites) for (const position of POSITIONS) {
      const row = mp.rows.find(r => r.site_id === site_id && r.position === position);
      const required = Math.max(0, (row ? row.roster : 0) + [2, 0, -1, 1, 0][k++ % 5]);
      if (required) manpower.upsertRequirement(db, { site_id, position, required });
    }

    // The last working day before today is marked: two absent, everyone else present.
    let last = addDays(D, -1);
    for (let n = 0; n < 7 && calendar.isOffDay(db, last); n++) last = addDays(last, -1);
    const absent = attendance.rowsFor(db, last).filter(r => r.state === 'unmarked').slice(2, 4)
      .map((r, i) => ({ employee_id: r.employee.id, remark: i ? null : 'Bus late' }));
    attendance.post(db, { date: last, absent, present_rest: true, include_off_day: true });

    auth.setSetting(db, 'sample_data', D);
    return { sites: SITES.length, positions: POSITIONS.length, employees: COUNT, fields: [safety.label] };
  });
}

// The getting-started checklist on the dashboard: what is done so far.
function progress(db) {
  return {
    sites: db.prepare('SELECT COUNT(*) AS n FROM sites WHERE deleted_at IS NULL').get().n,
    positions: db.prepare("SELECT COUNT(*) AS n FROM lists WHERE list = 'positions' AND archived_at IS NULL").get().n,
    employees: db.prepare('SELECT COUNT(*) AS n FROM employees WHERE deleted_at IS NULL').get().n,
    marked_days: db.prepare('SELECT COUNT(DISTINCT date) AS n FROM attendance').get().n,
    users: db.prepare('SELECT COUNT(*) AS n FROM users WHERE active = 1').get().n,
    empty: !count(db, 'employees') && !count(db, 'sites'),
    sample_data: auth.getSetting(db, 'sample_data'),
  };
}

module.exports = { load, progress };
