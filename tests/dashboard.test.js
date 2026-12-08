'use strict';
process.env.ROSTR_TODAY = '2026-03-10';
const h = require('./helpers');
const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const { dashboard } = require('../server/dashboard');
const calendar = require('../server/calendar');
const { build } = require('./scenario');
after(h.cleanup);

const qs = (o) => new URLSearchParams(o);

test('dashboard: fixed scenario, every field by hand', () => {
  const db = h.newDb();
  build(db);
  const d = dashboard(db, qs({}));
  assert.equal(d.date, '2026-03-10');
  // 19 live employees. Working on D: W1 W2 W5 W7 W8 W10 W13 W14 W15 W16 = 10 (W3 joins tomorrow; W9 inactive; W4/W6/W11/W12/W17/W18/W19 have left).
  // total = not offboarded (active: W1 W2 W3 W7 W8 W10 W13 W14 W16 = 9, inactive W9 = 1, training W15 = 1 -> 11) + W5 still within last working date = 12.
  assert.equal(d.total, 12);
  // on_leave: W2 (03-09..03-11) and W14 (03-10). W1's leave is cancelled, W8's starts 03-18, W9's ended 03-09 -> 2.
  assert.equal(d.on_leave, 2);
  // expected = working (10) minus on leave (W2, W14) = 8: W1 W5 W7 W8 W10 W13 W15 W16.
  // Records on D: W1 present, W5 present, W8 present (3); W7 absent, W10 absent (2); W2 present is ignored (on leave).
  assert.equal(d.expected, 8);
  assert.equal(d.present, 3);
  assert.equal(d.absent, 2);
  assert.equal(d.unmarked, 3); // 8 - 3 - 2: W13, W15, W16
  assert.deepEqual(d.by_status, { active: 9, inactive: 1, training: 1, resigned: 1 });
  // by_site over the 12 total: Alpha W1 W2 W3 W5 W7 W8 W9 = 7; Beta W10 W13 W14 W15 = 4; W16 has no site = 1.
  assert.deepEqual(d.by_site, { Alpha: 7, Beta: 4, unassigned: 1 });
  // Welder W1 W2 W3 W5 W7 W10 = 6; Rigger W8 W9 W13 W14 W15 = 5; W16 none.
  assert.deepEqual(d.by_position, { Welder: 6, Rigger: 5, unassigned: 1 });
  assert.deepEqual(d.by_vendor, { V1: 3, unassigned: 9 }); // W1 W2 W10
  assert.deepEqual(d.by_shift, { Day: 3, Night: 1, unassigned: 8 }); // Day W1 W7 W8; Night W2
  // manpower grand total (see manpower.test.js): required 13, roster 9, shortage 6, filled 4, added 2, excess 2.
  assert.deepEqual(d.manpower, { required: 13, roster: 9, shortage: 6, to_be_filled: 4, to_be_added: 2, excess: 2 });
  // Open slots: W4, W5, W12, W17, W18 and W19 (no site, resigned 03-05) = 6. W6 is replaced, W11 needs none.
  // days_vacant: W4 1, W5 0, W12 99 (2025-12-01 to 2026-03-10), W17 18, W18 28, W19 5 -> only W12 is over 30.
  assert.deepEqual(d.open_slots, { count: 6, older_than_30: 1 });
  // Returning in 7 days (03-10..03-17): W2 (to 03-11) and W14 (to 03-10) = 2. Not W8 (03-20), W9 (03-09) or the cancelled one.
  assert.equal(d.returning_soon, 2);
  // Rate over 02-08..03-09: W1 P (03-09), W1 P (03-05), W7 A (03-09), W8 P (02-08), W10 P (03-09) = 4 present of 5.
  // Left out: W8 absent 02-07 (before the window) and every record on D itself.
  assert.equal(d.attendance_rate_30d, 0.8);
  // Hires in 02-09..03-10: W7 (02-15), W10 (02-09, first day), W15 (03-10) = 3. W13 joined 02-08 (one day too early); W3 joins 03-11.
  assert.equal(d.new_hires_30d, 3);
  // Left in 02-09..03-10 by last working date: W4, W5, W17 (02-20), W18 (02-10) = 4; W6 (02-01) is older.
  // W19 has a status event into resigned on 03-05 and no last working date = +1; W17 has both and counts once -> 5.
  assert.equal(d.left_30d, 5);
  db.close();
});

test('dashboard: off days give expected 0; future date is refused; no records gives a null rate', () => {
  const db = h.newDb();
  build(db);
  h.throwsHttp(() => dashboard(db, qs({ date: '2026-03-11' })), 400, 'future_date');
  try {
    process.env.ROSTR_TODAY = '2026-03-13'; // a Friday: the weekly off day
    const fri = dashboard(db, qs({}));
    assert.equal(fri.date, '2026-03-13');
    assert.deepEqual([fri.expected, fri.present, fri.absent, fri.unmarked], [0, 0, 0, 0]);
    // A holiday is an off day too: Wednesday 03-11 declared a holiday.
    calendar.addHoliday(db, { date: '2026-03-11', name: 'Founding day' });
    const wed = dashboard(db, qs({ date: '2026-03-11' }));
    assert.equal(wed.expected, 0);
    assert.equal(dashboard(db, qs({ date: '2026-03-10' })).expected, 8); // the day before is a normal day
  } finally { process.env.ROSTR_TODAY = '2026-03-10'; }
  const empty = h.newDb();
  assert.equal(dashboard(empty, qs({})).attendance_rate_30d, null);
  assert.equal(dashboard(empty, qs({})).total, 0);
  db.close();
});
