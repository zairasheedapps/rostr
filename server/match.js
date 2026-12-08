'use strict';
// Paste matcher: lines of names or staff IDs (with an optional note) against the daily-log rows. Never writes.
function matchLines(rows, text) {
  const people = rows.map(r => ({ id: r.employee.id, sid: String(r.employee.staff_id).toLowerCase(), name: String(r.employee.name).toLowerCase() }));
  const out = { matched: [], ambiguous: [], not_found: [] };
  for (const raw of text.split(/\r?\n/)) {
    const shown = raw.trim();
    const line = shown.replace(/^\d+\s*[.)]\s*/, ''); // "1." or "2)" numbering
    if (!line) continue;
    // A line that is exactly a staff ID wins before the note split, so IDs like "EMP-7" keep their hyphen.
    let c = line.length >= 3 ? people.filter(p => p.sid === line.toLowerCase()) : [];
    let name = line, note = null;
    if (!c.length) {
      const i = line.search(/[-\u2013:]/);
      if (i >= 0) { name = line.slice(0, i).trim(); note = line.slice(i + 1).trim() || null; }
    }
    if (name.length < 3) continue;
    const q = name.toLowerCase();
    if (!c.length) c = people.filter(p => q.split(/[\s,]+/).some(t => t.length >= 3 && t === p.sid));
    if (!c.length) c = people.filter(p => p.name.includes(q));
    if (!c.length) {
      const words = q.split(/\s+/).filter(w => w.length >= 3);
      if (words.length) c = people.filter(p => words.every(w => p.name.includes(w)));
    }
    if (!c.length) out.not_found.push(shown);
    else if (c.length === 1) out.matched.push({ line: shown, employee_id: c[0].id, note });
    else out.ambiguous.push({ line: shown, candidates: c.map(p => p.id) });
  }
  return out;
}

module.exports = { matchLines };
