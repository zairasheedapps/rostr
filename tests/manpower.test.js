'use strict';
process.env.ROSTR_TODAY = '2026-03-10';
const h = require('./helpers');
const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const manpower = require('../server/manpower');
const { build } = require('./scenario');
after(h.cleanup);

const qs = (o) => new URLSearchParams(o);
const pick = (r) => ({ required: r.required, active: r.active, on_leave: r.on_leave, roster: r.roster, vacant: r.vacant,
  shortage: r.shortage, to_be_filled: r.to_be_filled, to_be_added: r.to_be_added, excess: r.excess, gap: r.gap });

test('manpower: fixed scenario, every column by hand', () => {
  const db = h.newDb();
  const { A } = build(db);
  const r = manpower.manpower(db, qs({}));
  assert.equal(r.date, '2026-03-10');
  assert.deepEqual(r.rows.map(x => `${x.site}/${x.position}`), ['Alpha/Welder', 'Alpha/Rigger', 'Beta/Welder', 'Beta/Rigger']);

  // Alpha/Welder: required 7. Working on D: W1, W2 (on leave, keeps seat), W5 (resigned, last day = D), W7 -> active 4, on_leave 1.
  //   Not working: W3 (joins tomorrow), W4 (left yesterday), W6 (left in Feb). roster 4. Open slots: W4, W5 (W6 is replaced by W7) -> vacant 2.
  //   shortage 7-4 = 3; to_be_filled min(2,3) = 2; to_be_added 3-2 = 1; excess 0; gap 4-7 = -3.
  assert.deepEqual(pick(r.rows[0]), { required: 7, active: 4, on_leave: 1, roster: 4, vacant: 2, shortage: 3, to_be_filled: 2, to_be_added: 1, excess: 0, gap: -3 });
  // Alpha/Rigger: required 2. Working: W8 only (W9 is inactive) -> active 1. Slots: W17, W18 -> vacant 2.
  //   shortage 2-1 = 1; vacant is capped by shortage: to_be_filled min(2,1) = 1; to_be_added 0; gap -1.
  assert.deepEqual(pick(r.rows[1]), { required: 2, active: 1, on_leave: 0, roster: 1, vacant: 2, shortage: 1, to_be_filled: 1, to_be_added: 0, excess: 0, gap: -1 });
  // Beta/Welder: required 3. Working: W10 -> active 1. W11 is offboarded with no_replacement_needed (no slot); W12 is a slot -> vacant 1.
  //   shortage 2; to_be_filled min(1,2) = 1; to_be_added 1; gap -2.
  assert.deepEqual(pick(r.rows[2]), { required: 3, active: 1, on_leave: 0, roster: 1, vacant: 1, shortage: 2, to_be_filled: 1, to_be_added: 1, excess: 0, gap: -2 });
  // Beta/Rigger: required 1. Working: W13, W14 (on leave), W15 (Training status, group working, joins today) -> active 3, on_leave 1, roster 3.
  //   shortage 0; excess 3-1 = 2; gap +2; no slots.
  assert.deepEqual(pick(r.rows[3]), { required: 1, active: 3, on_leave: 1, roster: 3, vacant: 0, shortage: 0, to_be_filled: 0, to_be_added: 0, excess: 2, gap: 2 });

  // Site totals. Alpha: required 7+2 = 9, active 4+1 = 5, on_leave 1, roster 5, vacant 2+2 = 4, shortage 3+1 = 4, filled 2+1 = 3, added 1+0 = 1, excess 0, gap -4.
  //   Beta: required 3+1 = 4, active 1+3 = 4, on_leave 0+1 = 1, roster 4, vacant 1, shortage 2+0 = 2, filled 1, added 1, excess 2, gap -2+2 = 0.
  assert.deepEqual(r.site_totals.map(t => [t.site, pick(t)]), [
    ['Alpha', { required: 9, active: 5, on_leave: 1, roster: 5, vacant: 4, shortage: 4, to_be_filled: 3, to_be_added: 1, excess: 0, gap: -4 }],
    ['Beta', { required: 4, active: 4, on_leave: 1, roster: 4, vacant: 1, shortage: 2, to_be_filled: 1, to_be_added: 1, excess: 2, gap: 0 }]]);
  // Grand total: required 13, active 9, on_leave 2, roster 9, vacant 5, shortage 6, filled 4, added 2, excess 2, gap 9-13 = -4.
  // W16 has no site and W19 has no site: they are in no row.
  assert.deepEqual(pick(r.total), { required: 13, active: 9, on_leave: 2, roster: 9, vacant: 5, shortage: 6, to_be_filled: 4, to_be_added: 2, excess: 2, gap: -4 });

  // Capacity check uses the same roster. Alpha/Welder: roster 4 of 7 -> not full; Beta/Rigger: 3 of 1 -> full.
  assert.deepEqual(manpower.check(db, qs({ site_id: String(A), position: 'Welder' })), { required: 7, roster: 4, full: false, has_requirement: true });
  const none = manpower.check(db, qs({ site_id: String(A), position: 'Nobody' }));
  assert.deepEqual(none, { required: 0, roster: 0, full: true, has_requirement: false });
  h.throwsHttp(() => manpower.check(db, qs({ position: 'Welder' })), 400);

  // The date matters: on 2026-03-09 W4 still works (last day) and W5 too, W2's leave began that day (still on the roster).
  // Alpha/Welder then: W1, W2, W4, W5, W7 = 5 active, 1 on leave; slots W4, W5 -> vacant 2; shortage 2, filled 2, added 0, gap -2.
  const y = manpower.manpower(db, qs({ date: '2026-03-09' })).rows[0];
  assert.deepEqual(pick(y), { required: 7, active: 5, on_leave: 1, roster: 5, vacant: 2, shortage: 2, to_be_filled: 2, to_be_added: 0, excess: 0, gap: -2 });
  h.throwsHttp(() => manpower.manpower(db, qs({ date: 'nope' })), 400);
  db.close();
});

test('requirements: upsert on (site, position), update, hard delete returns the row', () => {
  const db = h.newDb();
  const { A, B } = build(db);
  const n0 = manpower.listRequirements(db, qs({})).length;
  const again = manpower.upsertRequirement(db, { site_id: A, position: 'Welder', required: 9, notes: 'night crew' });
  assert.equal(again.required, 9);
  assert.equal(manpower.listRequirements(db, qs({})).length, n0); // same key: updated, not added
  assert.equal(manpower.listRequirements(db, qs({ site_id: String(B) })).length, 2);
  assert.equal(manpower.updateRequirement(db, again.id, { required: 8 }).notes, 'night crew');
  h.throwsHttp(() => manpower.updateRequirement(db, again.id, { required: -1 }), 400);
  h.throwsHttp(() => manpower.upsertRequirement(db, { site_id: A, position: 'Nobody', required: 1 }), 400);
  h.throwsHttp(() => manpower.upsertRequirement(db, { site_id: 9999, position: 'Welder', required: 1 }), 400);
  h.throwsHttp(() => manpower.upsertRequirement(db, { site_id: A, position: 'Welder', required: 1.5 }), 400);
  assert.equal(manpower.removeRequirement(db, again.id).required, 8);
  h.throwsHttp(() => manpower.removeRequirement(db, again.id), 404);
  assert.equal(manpower.listRequirements(db, qs({})).length, n0 - 1);
  db.close();
});
