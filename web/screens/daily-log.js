'use strict';
// Daily log screen: employee cards (photo or initials), grouped by site, like a kiosk. Each card has Present and
// Absent buttons; a tap saves at once and the toast offers Undo. ⋯ opens a sheet for a reason, leave or the profile.
// "Set the other N present" fills only the employees still waiting and never changes a saved mark.
// Leave is never marked here: employees on approved leave show as On leave and the server refuses to mark them.

(() => {
  const st = { el: null, date: null, data: null, sites: [], site: 'all', q: '', filter: 'all', busy: new Set(), undo: null };
  // A toast with Undo; Ctrl+Z on this screen runs the same undo.
  const undoable = (msg, fn) => { st.undo = fn; toast(msg, 'success', () => { st.undo = null; fn(); }); };

  const siteName = (id) => (st.sites.find(s => s.id === id) || {}).name || 'No site';
  const rows = () => (st.data ? st.data.rows : []);
  const rowOf = (id) => rows().find(r => r.employee.id === id);
  // leave, present, absent or waiting (no mark saved yet)
  const stateOf = (r) => (r.state === 'leave' ? 'leave' : r.status || 'waiting');
  const LABEL = { all: 'Everyone', present: '✓ Present', absent: '✕ Absent', leave: '🌴 On leave', waiting: '⏳ Waiting' };
  const fmtLong = (d) => fmtDate(d, { weekday: 'long', day: 'numeric', month: 'short', year: 'numeric' });
  const fmtShort = (d) => fmtDate(d, { weekday: 'short', day: 'numeric', month: 'short' });

  async function load(date) {
    const [data, sites] = await Promise.all([api('GET', `/api/daily-log?date=${date}`), api('GET', '/api/sites?size=500&sort=name')]);
    st.date = data.date; st.data = data; st.sites = sites.items;
  }

  function counts() {
    const c = { all: rows().length, present: 0, absent: 0, leave: 0, waiting: 0 };
    for (const r of rows()) c[stateOf(r)]++;
    return c;
  }

  function visible() {
    const q = st.q.toLowerCase();
    return rows().filter(r => (st.site === 'all' || String(r.employee.site_id) === st.site)
      && (st.filter === 'all' || stateOf(r) === st.filter)
      && (!q || r.employee.name.toLowerCase().includes(q) || String(r.employee.staff_id).toLowerCase().includes(q)));
  }

  // ---------------- render ----------------

  function render() {
    const el = st.el;
    if (!el || !el.isConnected) return;
    const write = canWrite();
    const today = todayIso();
    const d = st.data;
    const list = visible();
    const sites = [...new Set(rows().map(r => r.employee.site_id))].sort((a, b) => siteName(a).localeCompare(siteName(b)));
    const groups = [];
    for (const r of list) {
      let g = groups.find(x => x.site === r.employee.site_id);
      if (!g) groups.push(g = { site: r.employee.site_id, rows: [] });
      g.rows.push(r);
    }
    groups.sort((a, b) => siteName(a.site).localeCompare(siteName(b.site)));

    el.innerHTML = `<div class="dl-root">
      <div class="dl-head">
        <h2><span aria-hidden="true">📝</span> Daily log</h2>
        <div class="dl-date">
          <button type="button" class="dl-step" id="prevDay" aria-label="Previous day">‹</button>
          <span class="dl-day">${st.date === today ? 'Today · ' : ''}${esc(fmtShort(st.date))}</span>
          <button type="button" class="dl-step" id="nextDay" aria-label="Next day"${st.date >= today ? ' disabled' : ''}>›</button>
          ${st.date !== today ? '<button type="button" class="dl-pill" id="goToday">Today</button>' : ''}
          <label class="dl-pill dl-pick"><span aria-hidden="true">📅</span> Pick a day<input type="date" id="dlDate" value="${esc(st.date)}" max="${today}" aria-label="Pick a day"></label>
          <a class="dl-pill" href="/api/export/daily?date=${esc(st.date)}" download><span aria-hidden="true">📥</span> Excel</a>
        </div>
      </div>
      ${d.off ? `<div class="notice dl-off"><span aria-hidden="true">📅</span> ${esc(d.holiday_name ? `Holiday: ${d.holiday_name}.` : 'This is a weekly day off.')} Mark only the employees who worked.</div>` : ''}
      ${write ? '' : '<div class="notice" style="margin-bottom:14px"><span aria-hidden="true">👀</span> You can view the log. Managers and supervisors mark it.</div>'}
      <div class="dl-stats" id="dlStats" role="group" aria-label="Show">${statsHtml()}</div>
      <div class="dl-tools">
        <div class="dl-seg" role="group" aria-label="Site">
          <button type="button" data-site="all" class="${st.site === 'all' ? 'on' : ''}" aria-pressed="${st.site === 'all'}">All sites</button>
          ${sites.map(s => `<button type="button" data-site="${s}" class="${st.site === String(s) ? 'on' : ''}" aria-pressed="${st.site === String(s)}">${esc(siteName(s))}</button>`).join('')}
        </div>
        <input type="search" id="dlSearch" class="dl-search" placeholder="Search name or badge no." aria-label="Search the daily log" value="${esc(st.q)}">
        ${write ? `<button type="button" class="btn btn-outline btn-small" id="typeBtn"><span aria-hidden="true">⌨️</span> Type absent list</button>
          <button type="button" class="btn btn-outline btn-small" id="sameBtn"><span aria-hidden="true">📋</span> Same as yesterday</button>` : ''}
      </div>
      ${!rows().length ? '<div class="card stub"><div class="stub-icon" aria-hidden="true">📝</div><div class="t">Nobody is working on this day</div><div class="s">Employees appear here from their joining date.</div></div>'
        : !list.length ? `<div class="card stub"><div class="t">Nothing found${st.q ? ` for “${esc(st.q)}”` : ''}</div><div class="s">Try another site or filter.</div></div>`
        : groups.map(g => `<section class="dl-sec" aria-label="${esc(siteName(g.site))}">
            <div class="dl-sech"><h3>${esc(siteName(g.site))}</h3><span id="sec-${g.site}">${secCount(g.site)}</span></div>
            <div class="dl-grid">${g.rows.map(r => cardHtml(r, write)).join('')}</div></section>`).join('')}
      <div class="dl-foot" id="dlFoot">${footHtml(write)}</div>
    </div>`;
    bind();
  }

  function statsHtml() {
    const c = counts();
    return ['all', 'present', 'absent', 'leave', 'waiting'].map(k =>
      `<button type="button" class="dl-stat s-${k}${st.filter === k ? ' on' : ''}" data-filter="${k}" aria-pressed="${st.filter === k}"><b>${c[k]}</b><span>${LABEL[k]}</span></button>`).join('');
  }

  function secCount(site) {
    const rs = rows().filter(r => r.employee.site_id === site);
    const ab = rs.filter(r => stateOf(r) === 'absent').length;
    return `${plural(rs.length, 'employee')}${ab ? ` · <b class="dl-abs">${ab} absent</b>` : ''}`;
  }

  function footHtml(write) {
    const n = counts().waiting;
    if (!write) return `<span class="s">${n ? `${plural(n, 'employee')} waiting` : 'Everyone is marked'}</span>`;
    return `<span class="s">${n ? `<strong>${n} waiting</strong> · each tap saves right away, with Undo` : '<strong>Everyone is marked.</strong> Each tap saves right away, with Undo'}</span>
      <button type="button" class="btn btn-success" id="restBtn"${n ? '' : ' disabled'}><span aria-hidden="true">✓</span> ${n ? `Set the other ${n} present` : 'All marked'}</button>`;
  }

  function cardHtml(r, write) {
    const s = stateOf(r), e = r.employee, busy = st.busy.has(e.id);
    const tag = s === 'leave' ? '<span class="kc-tag">🌴 On leave</span>' : '';
    const sub = [e.staff_id, e.position].filter(Boolean).map(esc).join(' · ');
    const why = s === 'absent' && r.remark ? `<div class="kc-why">${esc(r.remark)}</div>` : '';
    const actions = s === 'leave' ? '<div class="kc-sub">On approved leave</div>'
      : write ? `<div class="kc-seg" role="group" aria-label="${esc(e.name)}">
          <button type="button" class="p${s === 'present' ? ' on' : ''}" data-mark="present" aria-pressed="${s === 'present'}"${busy ? ' disabled' : ''}>✓ Present</button>
          <button type="button" class="a${s === 'absent' ? ' on' : ''}" data-mark="absent" aria-pressed="${s === 'absent'}"${busy ? ' disabled' : ''}>✕ Absent</button></div>`
      : `<div class="kc-state">${LABEL[s]}</div>`;
    return `<article class="kc ${s}${busy ? ' busy' : ''}" data-id="${e.id}" aria-label="${esc(e.name)}, ${LABEL[s].replace(/^\W+/, '')}">
      <div class="kc-ph" aria-hidden="true">${photoHtml(e)}</div>${tag}
      ${write && s !== 'leave' ? `<button type="button" class="kc-more" data-more aria-label="More for ${esc(e.name)}">⋯</button>` : ''}
      <div class="kc-strip"><div class="kc-nm">${esc(e.name)}</div><div class="kc-sub">${sub}</div>${why}${actions}</div></article>`;
  }

  // After one card changes: redraw that card, the counters, its site line and the footer (not the whole grid).
  function refresh(id) {
    const r = rowOf(id);
    const card = st.el.querySelector(`.kc[data-id="${id}"]`);
    if (!r || !card) return render();
    const focused = document.activeElement && card.contains(document.activeElement) ? document.activeElement.dataset.mark || 'more' : null;
    card.outerHTML = cardHtml(r, canWrite());
    $('#dlStats', st.el).innerHTML = statsHtml();
    const sec = $(`#sec-${r.employee.site_id}`, st.el); if (sec) sec.innerHTML = secCount(r.employee.site_id);
    $('#dlFoot', st.el).innerHTML = footHtml(canWrite());
    bind();
    const again = st.el.querySelector(`.kc[data-id="${id}"] ${focused === 'more' ? '[data-more]' : `[data-mark="${focused}"]`}`);
    if (focused && again) again.focus();
  }

  // ---------------- actions ----------------

  // What a row held before a change, so Undo can put it back.
  const snap = (r) => ({ status: r.status, remark: r.remark, source: r.source });
  function applyLocal(r, rec) { Object.assign(r, rec ? { status: rec.status, remark: rec.remark, source: rec.source, state: rec.status } : { status: null, remark: null, source: null, state: 'unmarked' }); }

  // Saves one mark. remark undefined keeps the saved reason when it stays absent.
  async function setMark(id, status, remark) {
    const r = rowOf(id);
    if (!r || st.busy.has(id) || stateOf(r) === 'leave') return;
    const rem = status === 'absent' ? (remark !== undefined ? remark : r.status === 'absent' ? r.remark : null) : null;
    if (r.status === status && (r.remark || null) === (rem || null)) return;
    const before = snap(r), date = st.date;
    st.busy.add(id); refresh(id);
    try {
      const rec = await api('PATCH', `/api/attendance/${id}/${date}`, { status, remark: rem || null });
      applyLocal(r, rec);
      undoable(`${r.employee.name}: ${status}`, () => putBack([[id, before]], date));
    } catch (e) { toast(e.message, 'error'); }
    st.busy.delete(id); refresh(id);
  }

  // Undo: each record goes back to what it was (no record = cleared).
  async function putBack(list, date) {
    try {
      for (const [id, b] of list) {
        if (b.status === null) await api('DELETE', `/api/attendance/${id}/${date}`).catch(e => { if (e.status !== 404) throw e; });
        else await api('PATCH', `/api/attendance/${id}/${date}`, { status: b.status, remark: b.remark });
      }
      if (st.date === date) { await load(date); render(); }
      toast(list.length === 1 ? 'Put back' : `Put back ${list.length} marks`);
    } catch (e) { toast(e.message, 'error'); }
  }

  async function restPresent() {
    const waiting = rows().filter(r => stateOf(r) === 'waiting').map(r => r.employee.id);
    if (!waiting.length) return;
    const date = st.date;
    const btn = $('#restBtn', st.el); if (btn) btn.disabled = true;
    try {
      const out = await api('POST', '/api/daily-log', { date, absent: [], present_rest: true, only_unmarked: true, include_off_day: true });
      await load(date); render();
      undoable(`Set ${plural(out.present, 'employee')} present`, () => putBack(waiting.map(id => [id, { status: null }]), date));
    } catch (e) { toast(e.message, 'error'); if (btn) btn.disabled = false; }
  }

  // Marks many absent at once (typed list, same as yesterday), one Undo for all.
  async function markMany(items, what) {
    const date = st.date, undo = [];
    let n = 0;
    try {
      for (const [id, remark] of items) {
        const r = rowOf(id);
        if (!r || stateOf(r) === 'leave' || (r.status === 'absent' && (r.remark || '') === (remark || r.remark || ''))) continue;
        const before = snap(r);
        applyLocal(r, await api('PATCH', `/api/attendance/${id}/${date}`, { status: 'absent', remark: remark || r.remark || null }));
        undo.push([id, before]); n++;
      }
    } catch (e) { toast(e.message, 'error'); }
    render();
    if (n) undoable(`${what}: ${plural(n, 'employee')} marked absent`, () => putBack(undo, date));
    return n;
  }

  async function sameAsYesterday() {
    try {
      const cal = await api('GET', `/api/calendar?from=${addDaysIso(st.date, -14)}&to=${addDaysIso(st.date, -1)}`);
      const prev = [...cal].reverse().find(x => !x.off);
      if (!prev) return toast('No working day in the last two weeks.', 'warning');
      const log = await api('GET', `/api/daily-log?date=${prev.date}`);
      const was = log.rows.filter(r => r.state === 'absent');
      if (!was.length) return toast(`Nobody was absent on ${fmtLong(prev.date)}.`, 'warning');
      const n = await markMany(was.map(r => [r.employee.id, r.remark]), `Copied from ${fmtShort(prev.date)}`);
      if (!n) toast(`The ${plural(was.length, 'employee')} absent on ${fmtShort(prev.date)} are already marked or not working today.`, 'warning');
    } catch (e) { toast(e.message, 'error'); }
  }

  // One line that is a badge number, whole or its unique ending ("1088" for NW-1088).
  function badgeOf(line) {
    const q = line.trim().replace(/^\d+\s*[.)]\s+/, '').toLowerCase();
    if (q.length < 3) return null;
    const ok = rows().filter(r => stateOf(r) !== 'leave');
    const exact = ok.filter(r => String(r.employee.staff_id).toLowerCase() === q);
    const hits = exact.length ? exact : ok.filter(r => String(r.employee.staff_id).toLowerCase().endsWith(q));
    return hits.length === 1 ? hits[0] : null;
  }

  function typeSheet() {
    const d = openDialog({
      title: 'Type the absent list', width: 520, cls: 'dl-sheet',
      body: `<p class="dlg-text">One badge number or name per line, or paste a list from a message. A reason after the name is kept.</p>
        <textarea id="absText" rows="7" class="dl-text" aria-label="Absent list" placeholder="1088\n1146 sick\nPriya Nair"></textarea>
        <div class="s" id="absMsg" role="status" style="margin-top:8px"></div>`,
      footer: '<button type="button" class="btn btn-outline" data-close>Cancel</button><button type="button" class="btn btn-success" id="absGo">Mark absent</button>',
    });
    $('#absGo', d.el).onclick = async () => {
      const text = $('#absText', d.el).value;
      if (!text.trim()) return $('#absText', d.el).focus();
      const items = [], rest = [];
      for (const line of text.split(/\r?\n/)) { const r = badgeOf(line); if (r) items.push([r.employee.id, null]); else if (line.trim()) rest.push(line); }
      try {
        const m = rest.length ? await api('POST', '/api/daily-log/match', { date: st.date, text: rest.join('\n') }) : { matched: [], ambiguous: [], not_found: [] };
        for (const x of m.matched) items.push([x.employee_id, x.note || null]);
        const problems = [];
        if (m.ambiguous.length) problems.push(`More than one match: ${m.ambiguous.map(a => `“${a.line}”`).join(', ')}`);
        if (m.not_found.length) problems.push(`Not found: ${m.not_found.map(t => `“${t}”`).join(', ')}`);
        await markMany(items, 'Typed list');
        if (problems.length) { $('#absText', d.el).value = [...m.ambiguous.map(a => a.line), ...m.not_found].join('\n'); $('#absMsg', d.el).textContent = problems.join('. ') + '. Fix these lines and press Mark absent again.'; }
        else d.close();
      } catch (e) { $('#absMsg', d.el).textContent = e.message; }
    };
  }

  const REASONS = ['Sick', 'No show', 'Late, sent home', 'Family emergency'];
  function markSheet(id) {
    const r = rowOf(id);
    if (!r) return;
    const e = r.employee;
    let pick = stateOf(r) === 'waiting' ? null : stateOf(r);
    const d = openDialog({
      title: e.name, width: 500, cls: 'dl-sheet',
      body: `<div class="sheet-id"><div class="sheet-photo" aria-hidden="true">${photoHtml(e)}</div>
          <div class="grow"><div class="s">${[e.staff_id, e.position, siteName(e.site_id)].filter(Boolean).map(esc).join(' · ')}</div><div class="s">${esc(fmtLong(st.date))}</div></div></div>
        <div class="sh-lbl" id="mkLbl">Mark</div>
        <div class="sh-seg" role="group" aria-labelledby="mkLbl">
          <button type="button" data-pick="present">✓ Present</button><button type="button" data-pick="absent">✕ Absent</button><button type="button" data-pick="leave">🌴 Leave…</button></div>
        <div id="whyBox"><label class="sh-lbl" for="whyIn">Reason (optional)</label>
          <input id="whyIn" class="sh-in" maxlength="500" value="${esc(r.remark || '')}">
          <div class="sh-chips">${REASONS.map(x => `<button type="button" data-why="${esc(x)}">${esc(x)}</button>`).join('')}</div></div>`,
      footer: `<a href="#/employees" id="toProfile" class="sh-link"><span aria-hidden="true">👤</span> Open profile</a>
        <button type="button" class="btn btn-outline" data-close>Cancel</button><button type="button" class="btn btn-success" id="mkDone">Done</button>`,
    });
    const paint = () => {
      for (const b of d.el.querySelectorAll('[data-pick]')) { b.classList.toggle('on', b.dataset.pick === pick); b.setAttribute('aria-pressed', b.dataset.pick === pick); }
      $('#whyBox', d.el).hidden = pick !== 'absent';
    };
    paint();
    for (const b of d.el.querySelectorAll('[data-pick]')) b.onclick = () => {
      if (b.dataset.pick === 'leave') { d.close(); window.Screens.leave.openOn = { employee_id: e.id, date: st.date }; location.hash = '#/leave'; return; }
      pick = b.dataset.pick; paint();
      if (pick === 'absent') $('#whyIn', d.el).focus();
    };
    for (const b of d.el.querySelectorAll('[data-why]')) b.onclick = () => { $('#whyIn', d.el).value = b.dataset.why; $('#whyIn', d.el).focus(); };
    $('#toProfile', d.el).onclick = () => { d.close(); window.Screens.employees.openOn = { id: e.id }; };
    $('#mkDone', d.el).onclick = () => { d.close(); if (pick) setMark(id, pick, pick === 'absent' ? $('#whyIn', d.el).value.trim() : null); };
    $('#whyIn', d.el).onkeydown = (ev) => { if (ev.key === 'Enter') $('#mkDone', d.el).click(); };
  }

  async function goTo(date) {
    if (!date || date === st.date) return;
    if (date > todayIso()) date = todayIso();
    st.el.querySelector('.dl-root').setAttribute('aria-busy', 'true');
    await loadInto(st.el, () => load(date), render);
  }

  function bind() {
    const el = st.el;
    $('#prevDay', el).onclick = () => goTo(addDaysIso(st.date, -1));
    $('#nextDay', el).onclick = () => goTo(addDaysIso(st.date, 1));
    const gt = $('#goToday', el); if (gt) gt.onclick = () => goTo(todayIso());
    $('#dlDate', el).onchange = (ev) => goTo(ev.target.value);
    for (const b of el.querySelectorAll('[data-site]')) b.onclick = () => { st.site = b.dataset.site; render(); };
    for (const b of el.querySelectorAll('[data-filter]')) b.onclick = () => { st.filter = st.filter === b.dataset.filter ? 'all' : b.dataset.filter; render(); $(`[data-filter="${st.filter}"]`, st.el).focus(); };
    $('#dlSearch', el).oninput = (ev) => { st.q = ev.target.value; render(); const s = $('#dlSearch', st.el); s.focus(); s.setSelectionRange(s.value.length, s.value.length); };
    for (const b of el.querySelectorAll('[data-mark]')) b.onclick = () => setMark(Number(b.closest('.kc').dataset.id), b.dataset.mark);
    for (const b of el.querySelectorAll('[data-more]')) b.onclick = () => markSheet(Number(b.closest('.kc').dataset.id));
    const tb = $('#typeBtn', el); if (tb) tb.onclick = typeSheet;
    const same = $('#sameBtn', el); if (same) same.onclick = sameAsYesterday;
    const rest = $('#restBtn', el); if (rest) rest.onclick = restPresent;
  }

  document.addEventListener('keydown', (ev) => {
    if (location.hash !== '#/daily-log' || !st.undo || document.querySelector('.modal.active')) return;
    const typing = ev.target.closest && ev.target.closest('input,select,textarea');
    if ((ev.ctrlKey || ev.metaKey) && !ev.shiftKey && ev.key.toLowerCase() === 'z' && !typing) {
      ev.preventDefault();
      const fn = st.undo; st.undo = null; document.getElementById('toast')?.classList.remove('active'); fn();
    }
  });

  window.Screens = window.Screens || {};
  window.Screens['daily-log'] = {
    async show(el) {
      st.el = el;
      if (!st.data) el.innerHTML = '<p class="s">Loading the daily log…</p>';
      // A link from the dashboard names a day (openOn); otherwise today.
      const want = this.openOn; this.openOn = null;
      await loadInto(el, () => load(want || todayIso()), render);
    },
  };
})();
