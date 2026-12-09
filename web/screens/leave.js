'use strict';
// Leave screen (4c): who is away this week (with the thinnest day), the month grid, and the leave list.
// Add, edit, cancel (with Undo) and restore a leave; overlap errors name the clashing leave.
// The server keeps leave as approved or cancelled only (no pending step).

(() => {
  const st = { el: null, week: null, month: null, leaves: [], employees: [], sites: [], types: [], showCancelled: false, modal: null };
  const TYPE_ICON = { Annual: '✈️', Sick: '🤒', Emergency: '🚨', Unpaid: '⏸️', Other: '📄' };
  const typeClass = (t) => (t === 'Annual' ? 'annual' : t === 'Sick' ? 'sick' : t === 'Emergency' ? 'emerg' : 'other');
  const icon = (t) => TYPE_ICON[t] || '📄';
  const emp = (id) => st.employees.find(e => e.id === id);
  const siteName = (id) => (st.sites.find(s => s.id === id) || {}).name || '';

  const mondayOf = (iso) => { const d = dateOf(iso); return addDaysIso(iso, -((d.getDay() + 6) % 7)); };
  const monthStart = (ym) => ym + '-01';
  const monthEnd = (ym) => { const [y, m] = ym.split('-').map(Number); return `${ym}-${pad2(new Date(y, m, 0).getDate())}`; };
  const shiftMonth = (ym, n) => { const [y, m] = ym.split('-').map(Number); const d = new Date(y, m - 1 + n, 1); return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}`; };
  const range = (a, b) => { const out = []; for (let d = a; d <= b; d = addDaysIso(d, 1)) out.push(d); return out; };
  const span = (l) => {
    const same = l.from_date === l.to_date;
    const a = dateOf(l.from_date), b = dateOf(l.to_date);
    if (same) return fmtDate(l.from_date);
    if (a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth()) return `${a.getDate()}–${fmtDate(l.to_date)}`;
    return `${fmtDate(l.from_date, { day: 'numeric', month: 'short' })} – ${fmtDate(l.to_date)}`;
  };
  const approved = () => st.leaves.filter(l => l.status === 'approved' && emp(l.employee_id));

  async function load() {
    const from = st.week < monthStart(st.month) ? st.week : monthStart(st.month);
    const weekEnd = addDaysIso(st.week, 6);
    const to = addDaysIso(monthEnd(st.month) > weekEnd ? monthEnd(st.month) : weekEnd, 60); // the list also shows the next two months
    const [leaves, employees, sites, types, statuses] = await Promise.all([
      api('GET', `/api/leaves?from=${from}&to=${to}`), allEmployees(), api('GET', '/api/sites?size=500&sort=name'), api('GET', '/api/lists/leave_types'), api('GET', '/api/statuses'),
    ]);
    const off = new Set(statuses.filter(s => s.group === 'offboarded').map(s => s.value));
    Object.assign(st, { leaves, employees, sites: sites.items, types: types.map(t => t.value), offStatuses: off });
  }

  // ---------------- render ----------------

  function render() {
    const el = st.el;
    if (!el || !el.isConnected) return;
    const write = canWrite();
    const today = todayIso();
    const days = range(st.week, addDaysIso(st.week, 6));
    const appr = approved();
    const inWeek = appr.filter(l => l.from_date <= days[6] && l.to_date >= days[0]);
    const awayOn = (d) => appr.filter(l => l.from_date <= d && l.to_date >= d);
    const perDay = days.map(d => new Set(awayOn(d).map(l => l.employee_id)).size);
    const max = Math.max(0, ...perDay);
    const thin = perDay.indexOf(max);
    const thinSites = [...new Set(awayOn(days[thin]).map(l => siteName(emp(l.employee_id).site_id)).filter(Boolean))];
    const dayLabel = (d) => fmtDate(d, { weekday: 'short', day: 'numeric' });
    const tileClass = (n) => (n === max && max >= 3 ? 'dst-red' : n >= 2 ? 'dst-amber' : 'dst-green');

    // week rows: one per employee, a bar per leave (clipped to the week)
    const byEmp = new Map();
    for (const l of inWeek) { if (!byEmp.has(l.employee_id)) byEmp.set(l.employee_id, []); byEmp.get(l.employee_id).push(l); }
    const weekRows = [...byEmp].sort((a, b) => emp(a[0]).name.localeCompare(emp(b[0]).name)).map(([id, ls]) => {
      const e = emp(id);
      return `<div class="ux-week lv-wrow"><div class="t">${esc(e.name)}<div class="s">${esc(siteName(e.site_id))}</div></div>
        ${ls.map(l => {
          const a = Math.max(0, days.indexOf(l.from_date < days[0] ? days[0] : l.from_date));
          const b = days.indexOf(l.to_date > days[6] ? days[6] : l.to_date);
          return `<div class="ux-bar ${typeClass(l.type)}" style="grid-column:${a + 2} / span ${b - a + 1}" title="${esc(l.type)} · ${esc(span(l))}"><span aria-hidden="true">${icon(l.type)}</span> ${esc(l.type)}<span class="sr-only">, ${esc(span(l))}</span></div>`;
        }).join('')}</div>`;
    }).join('');

    // month grid
    const mDays = range(monthStart(st.month), monthEnd(st.month));
    const inMonth = appr.filter(l => l.from_date <= mDays[mDays.length - 1] && l.to_date >= mDays[0]);
    const monthEmp = [...new Set(inMonth.map(l => l.employee_id))].sort((a, b) => emp(a).name.localeCompare(emp(b).name));
    const cellFor = (id, d) => inMonth.find(l => l.employee_id === id && l.from_date <= d && l.to_date >= d);
    const monthName = fmtDate(monthStart(st.month), { month: 'long', year: 'numeric' });

    // list: everything from the start of the shown month on, newest last
    const list = st.leaves.filter(l => l.to_date >= monthStart(st.month) && emp(l.employee_id) && (st.showCancelled || l.status === 'approved'));
    const cancelledCount = st.leaves.filter(l => l.status === 'cancelled' && l.to_date >= monthStart(st.month)).length;

    el.innerHTML = `
      <div class="page-head">
        <div><h2><span aria-hidden="true">🌴</span> Leave</h2><p>Leave records by employee, ${esc(monthName)}</p></div>
        <div class="emp-row" style="margin:0">
          <a class="btn btn-info" href="/api/export/leaves?from=${monthStart(st.month)}&to=${monthEnd(st.month)}" download><span aria-hidden="true">📥</span> Export Excel</a>
          ${write ? '<button type="button" class="btn btn-success" id="addLeave">+ Add leave</button>' : ''}
        </div>
      </div>
      <section class="card lv-card" aria-labelledby="weekTitle">
        <div class="emp-row" style="margin-bottom:12px">
          <h3 id="weekTitle" class="lv-h3">Who is away: week of ${esc(fmtDate(st.week, { day: 'numeric', month: 'short' }))}</h3>
          <div class="emp-row" style="margin:0 0 0 auto">
            <button type="button" class="dl-step" id="prevWeek" aria-label="Previous week">‹</button>
            ${st.week !== mondayOf(today) ? '<button type="button" class="dl-quick" id="thisWeek">This week</button>' : ''}
            <button type="button" class="dl-step" id="nextWeek" aria-label="Next week">›</button>
          </div>
        </div>
        <div class="ux-week"><div></div>${days.map(d => `<div class="d${d === today ? ' today' : ''}">${esc(dayLabel(d))}</div>`).join('')}</div>
        ${weekRows || '<p class="s lv-empty">Nobody is on leave this week.</p>'}
        <div class="ux-week" style="margin-top:12px"><div class="s">People away per day</div>
          ${perDay.map((n, i) => `<div class="tile ${tileClass(n)}" aria-label="${esc(dayLabel(days[i]))}: ${n} away"><div class="n">${n}</div><div class="l">away</div></div>`).join('')}</div>
        ${max >= 2 ? `<div class="notice" style="margin-top:14px"><span aria-hidden="true">⚠️</span> ${esc(fmtDate(days[thin], { weekday: 'short', day: 'numeric' }))} is the thinnest day:
          ${max} people away at once${thinSites.length ? ` (${esc(thinSites.join(', '))})` : ''}. Approve more leave that day with care.</div>` : ''}
      </section>
      <div class="dl-bar lv-monthbar">
        <button type="button" class="dl-step" id="prevMonth" aria-label="Previous month">‹</button>
        <span class="lv-month">${esc(monthName)}</span>
        <button type="button" class="dl-step" id="nextMonth" aria-label="Next month">›</button>
        <button type="button" class="dl-quick" id="goToday">Today</button>
        <div class="lv-legend">${st.types.map(t => `<span class="lv-type ${typeClass(t)}"><span aria-hidden="true">${icon(t)}</span> ${esc(t)}</span>`).join('')}</div>
      </div>
      <section class="card lv-card" aria-label="Leave in ${esc(monthName)}">
        ${monthEmp.length ? `<div class="lv-grid" style="grid-template-columns:minmax(120px,170px) repeat(${mDays.length},minmax(0,1fr))" role="table" aria-label="Leave days in ${esc(monthName)}">
          <div class="lv-gh" role="columnheader">Employee</div>
          ${mDays.map(d => `<div class="lv-gd${d === today ? ' today' : ''}" role="columnheader">${dateOf(d).getDate()}</div>`).join('')}
          ${monthEmp.map(id => `<div class="lv-gn" role="rowheader">${esc(emp(id).name)}</div>${mDays.map(d => {
            const l = cellFor(id, d);
            return l ? `<div class="lv-c ${typeClass(l.type)}${d === today ? ' today' : ''}" role="cell" title="${esc(l.type)}">${esc(l.type[0])}<span class="sr-only"> ${esc(l.type)} ${esc(fmtDate(d))}</span></div>`
              : `<div class="lv-c${d === today ? ' today' : ''}" role="cell"></div>`;
          }).join('')}`).join('')}
        </div>
        <p class="s" style="margin-top:10px">Showing ${plural(monthEmp.length, 'employee')} with leave this month.${mDays.includes(today) ? ` Column ${dateOf(today).getDate()} is today.` : ''}</p>`
        : `<p class="s lv-empty">No leave in ${esc(monthName)}.</p>`}
      </section>
      <div class="emp-row" style="margin:20px 0 10px"><h3 class="lv-h3">Leave from ${esc(monthName)} on</h3>
        ${cancelledCount ? `<label class="toggle-label" style="margin-left:auto"><input type="checkbox" id="showCancelled"${st.showCancelled ? ' checked' : ''}> Show cancelled (${cancelledCount})</label>` : ''}</div>
      ${list.length ? list.map(l => {
        const e = emp(l.employee_id);
        const done = l.to_date < today;
        return `<div class="card lv-item${l.status === 'cancelled' ? ' cancelled' : ''}">
          <div class="grow"><div class="t">${esc(e.name)}</div><div class="s">${esc(span(l))} · ${plural(l.days, 'day')}${l.working_days !== l.days ? ` (${l.working_days} working)` : ''}${l.reason ? ' · ' + esc(l.reason) : ''}</div></div>
          <span class="lv-type ${typeClass(l.type)}"><span aria-hidden="true">${icon(l.type)}</span> ${esc(l.type)}</span>
          ${l.status === 'cancelled' ? '<span class="lv-state off"><span aria-hidden="true">🚫</span> Cancelled</span>'
            : `<span class="lv-state ok"><span aria-hidden="true">✅</span> ${done ? 'Taken' : 'Approved'}</span>`}
          ${write ? (l.status === 'cancelled' ? `<button type="button" class="btn btn-small btn-outline" data-restore="${l.id}" aria-label="Restore ${esc(e.name)}'s ${esc(l.type)} leave">Restore</button>`
            : `<button type="button" class="btn btn-small btn-outline" data-edit="${l.id}" aria-label="Edit ${esc(e.name)}'s ${esc(l.type)} leave">Edit</button>
               <button type="button" class="btn btn-small btn-ghost" data-cancel="${l.id}" aria-label="Cancel ${esc(e.name)}'s ${esc(l.type)} leave">Cancel</button>`) : ''}
        </div>`;
      }).join('') : '<div class="card stub"><div class="stub-icon" aria-hidden="true">🌴</div><div class="t">No leave from this month on</div>' + (write ? '<div class="s">Add one with “+ Add leave”.</div>' : '') + '</div>'}
      ${st.modal ? modalHtml() : ''}`;
    bind();
  }

  // ---------------- add / edit ----------------

  function modalHtml() {
    const m = st.modal; // { id, employee_id, type, from_date, to_date, reason, error }
    const l = m.id ? st.leaves.find(x => x.id === m.id) : null;
    const choices = st.employees.filter(e => !st.offStatuses.has(e.status)).sort((a, b) => a.name.localeCompare(b.name));
    return `<div class="modal active" id="leaveModal" role="dialog" aria-modal="true" aria-labelledby="leaveTitle">
      <div class="modal-content" style="max-width:520px">
        <div class="modal-header"><h2 id="leaveTitle">${l ? `Edit leave: ${esc(emp(l.employee_id).name)}` : 'Add leave'}</h2>
          <button type="button" class="modal-close-btn" id="closeModal" aria-label="Close">✕</button></div>
        <form id="leaveForm" novalidate>
          <div class="error-message${m.error ? ' show' : ''}" id="leaveError" role="alert">${m.error ? esc(m.error) : ''}</div>
          ${l ? '' : `<div class="form-group"><label for="lvEmp">Employee</label>
            <select id="lvEmp"><option value="">Choose an employee</option>${choices.map(e => `<option value="${e.id}"${m.employee_id === e.id ? ' selected' : ''}>${esc(e.name)} · ${esc(e.staff_id)}</option>`).join('')}</select></div>`}
          <div class="form-group"><label for="lvType">Type</label>
            <select id="lvType">${st.types.map(t => `<option${m.type === t ? ' selected' : ''}>${esc(t)}</option>`).join('')}</select></div>
          <div class="grid-2" style="gap:12px">
            <div class="form-group"><label for="lvFrom">From</label><input type="date" id="lvFrom" value="${esc(m.from_date)}"></div>
            <div class="form-group"><label for="lvTo">To (last day away)</label><input type="date" id="lvTo" value="${esc(m.to_date)}"></div>
          </div>
          <div class="form-group"><label for="lvReason">Reason (optional)</label><input type="text" id="lvReason" maxlength="500" value="${esc(m.reason || '')}"></div>
          <div class="modal-footer">
            <button type="button" class="btn btn-ghost" id="cancelModal">Close</button>
            <button type="submit" class="btn btn-success" id="saveLeave">${l ? 'Save changes' : 'Add leave'}</button>
          </div>
        </form>
      </div></div>`;
  }

  function openModal(leave, opener) {
    const t = todayIso();
    st.modal = leave ? { id: leave.id, type: leave.type, from_date: leave.from_date, to_date: leave.to_date, reason: leave.reason }
      : { employee_id: null, type: st.types[0], from_date: t, to_date: t, reason: '' };
    st.opener = opener;
    render();
    const first = st.el.querySelector('#lvEmp') || st.el.querySelector('#lvType');
    if (first) first.focus();
  }

  function closeModal() {
    st.modal = null;
    render();
    const back = st.opener && st.el.querySelector(st.opener);
    if (back) back.focus();
  }

  // A 409 names the clashing leave; say which one, so the fix is obvious.
  function overlapText(e, employeeName) {
    const o = e.data && e.data.leave;
    if (e.code !== 'leave_overlap' || !o) return e.message;
    return `${employeeName} already has ${o.type} leave ${span(o)} that overlaps these dates. Change the dates, or cancel that leave first.`;
  }

  async function saveModal() {
    const m = st.modal;
    const read = (id) => { const x = st.el.querySelector(id); return x ? x.value : undefined; };
    Object.assign(m, { type: read('#lvType'), from_date: read('#lvFrom'), to_date: read('#lvTo'), reason: read('#lvReason').trim() });
    if (!m.id) m.employee_id = Number(read('#lvEmp')) || null;
    const fail = (msg) => { m.error = msg; render(); const b = $('#leaveError', st.el); if (b) b.scrollIntoView({ block: 'nearest' }); };
    if (!m.id && !m.employee_id) return fail('Choose an employee.');
    if (!m.from_date || !m.to_date) return fail('Enter both dates.');
    if (m.to_date < m.from_date) return fail('The last day cannot be before the first day.');
    const body = { type: m.type, from_date: m.from_date, to_date: m.to_date, reason: m.reason || null };
    const who = emp(m.id ? st.leaves.find(x => x.id === m.id).employee_id : m.employee_id).name;
    try {
      const btn = $('#saveLeave', st.el); btn.disabled = true;
      if (m.id) await api('PATCH', `/api/leaves/${m.id}`, body);
      else await api('POST', '/api/leaves', { employee_id: m.employee_id, ...body });
      st.modal = null;
      await load(); render();
      toast(`${m.id ? 'Saved' : 'Added'} ${m.type} leave for ${who}`);
    } catch (e) { fail(overlapText(e, who)); }
  }

  async function setStatus(id, action) {
    const l = st.leaves.find(x => x.id === id);
    const who = emp(l.employee_id).name;
    try {
      await api('POST', `/api/leaves/${id}/${action}`);
      await load(); render();
      if (action === 'cancel') toast(`Cancelled ${who}'s ${l.type} leave`, 'success', () => setStatus(id, 'restore'));
      else toast(`Restored ${who}'s ${l.type} leave`);
    } catch (e) { toast(overlapText(e, who), 'error'); }
  }

  async function move(fn) { fn(); await loadInto(st.el, load, render); }

  function bind() {
    const el = st.el;
    const on = (sel, fn) => { const x = $(sel, el); if (x) x.onclick = fn; };
    on('#prevWeek', () => move(() => { st.week = addDaysIso(st.week, -7); }));
    on('#nextWeek', () => move(() => { st.week = addDaysIso(st.week, 7); }));
    on('#thisWeek', () => move(() => { st.week = mondayOf(todayIso()); }));
    on('#prevMonth', () => move(() => { st.month = shiftMonth(st.month, -1); }));
    on('#nextMonth', () => move(() => { st.month = shiftMonth(st.month, 1); }));
    on('#goToday', () => move(() => { st.month = todayIso().slice(0, 7); st.week = mondayOf(todayIso()); }));
    on('#addLeave', () => openModal(null, '#addLeave'));
    const sc = $('#showCancelled', el); if (sc) sc.onchange = () => { st.showCancelled = sc.checked; render(); $('#showCancelled', st.el).focus(); };
    for (const b of el.querySelectorAll('[data-edit]')) b.onclick = () => openModal(st.leaves.find(l => l.id === Number(b.dataset.edit)), `[data-edit="${b.dataset.edit}"]`);
    for (const b of el.querySelectorAll('[data-cancel]')) b.onclick = () => setStatus(Number(b.dataset.cancel), 'cancel');
    for (const b of el.querySelectorAll('[data-restore]')) b.onclick = () => setStatus(Number(b.dataset.restore), 'restore');
    if (st.modal) {
      on('#closeModal', closeModal);
      on('#cancelModal', closeModal);
      $('#leaveModal', el).onmousedown = (ev) => { if (ev.target.id === 'leaveModal') closeModal(); };
      $('#leaveForm', el).onsubmit = (ev) => { ev.preventDefault(); saveModal(); };
    }
  }

  document.addEventListener('keydown', (ev) => {
    if (location.hash !== '#/leave' || !st.modal || ev.key !== 'Escape') return;
    ev.preventDefault(); closeModal();
  });

  window.Screens = window.Screens || {};
  window.Screens.leave = {
    async show(el) {
      st.el = el; st.modal = null;
      if (!st.week) { st.week = mondayOf(todayIso()); st.month = todayIso().slice(0, 7); }
      if (!st.employees.length) el.innerHTML = '<p class="s">Loading leave…</p>';
      // The daily log's "Leave…" names an employee and a day (openOn): open Add leave for them.
      const want = this.openOn; this.openOn = null;
      await loadInto(el, load, render);
      if (want && canWrite()) { openModal(null, null); Object.assign(st.modal, { employee_id: want.employee_id, from_date: want.date, to_date: want.date }); render(); const t = st.el.querySelector('#lvType'); if (t) t.focus(); }
    },
  };
})();
