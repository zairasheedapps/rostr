'use strict';
// Daily log screen (4c): pick a day, type the absent badges (everyone else is marked present on save),
// Same as yesterday, keys P / A / R / arrows / Ctrl+S, clear one saved mark (with Undo), Excel.
// Leave is never marked here: employees on approved leave show as On leave and are skipped by the server.

(() => {
  const st = {
    el: null, date: null, data: null, sites: [], site: 'all', q: '', typed: '', pick: 0,
    absent: new Map(), // employee_id -> remark: the draft of who is absent
    dirty: false, includeOff: false, saving: false, focusId: null,
  };

  const siteName = (id) => (st.sites.find(s => s.id === id) || {}).name || 'No site';
  const rows = () => (st.data ? st.data.rows : []);
  const rowOf = (id) => rows().find(r => r.employee.id === id);
  const isLeave = (r) => r.state === 'leave';
  const draftAbsent = (r) => !isLeave(r) && st.absent.has(r.employee.id);

  function resetDraft() {
    st.absent = new Map(rows().filter(r => r.state === 'absent').map(r => [r.employee.id, r.remark || '']));
    st.dirty = false; st.includeOff = false; st.typed = ''; st.pick = 0;
  }

  async function load(date) {
    const [data, sites] = await Promise.all([api('GET', `/api/daily-log?date=${date}`), api('GET', '/api/sites?size=500&sort=name')]);
    st.date = data.date; st.data = data; st.sites = sites.items;
    resetDraft();
  }

  // What a row shows: on leave, absent (draft), present (saved), or not marked yet.
  function shownState(r) {
    if (isLeave(r)) return 'leave';
    if (draftAbsent(r)) return 'absent';
    return r.status ? 'present' : 'unmarked'; // a saved absent taken off the list becomes present on save
  }

  function visible() {
    const q = st.q.toLowerCase();
    return rows().filter(r => (st.site === 'all' || String(r.employee.site_id) === st.site)
      && (!q || r.employee.name.toLowerCase().includes(q) || String(r.employee.staff_id).toLowerCase().includes(q)));
  }

  // As-you-type matches, from the loaded rows: badge ends with or contains the text, or the name contains it.
  function suggestions() {
    const q = st.typed.trim().toLowerCase();
    if (!q) return [];
    const ok = rows().filter(r => !isLeave(r) && !st.absent.has(r.employee.id));
    const sid = (r) => String(r.employee.staff_id).toLowerCase();
    const score = (r) => (sid(r) === q ? 0 : sid(r).endsWith(q) ? 1 : sid(r).includes(q) ? 2 : r.employee.name.toLowerCase().includes(q) ? 3 : 9);
    return ok.map(r => [score(r), r]).filter(([s]) => s < 9).sort((a, b) => a[0] - b[0]).slice(0, 5).map(([, r]) => r);
  }

  // One line that is a badge number, whole or its unique ending ("1088" for NW-1088).
  function badgeOf(line) {
    const q = line.trim().replace(/^\d+\s*[.)]\s+/, '').toLowerCase();
    if (q.length < 3) return null;
    const ok = rows().filter(r => !isLeave(r));
    const exact = ok.filter(r => String(r.employee.staff_id).toLowerCase() === q);
    const hits = exact.length ? exact : ok.filter(r => String(r.employee.staff_id).toLowerCase().endsWith(q));
    return hits.length === 1 ? hits[0] : null;
  }

  const fmtLong = (d) => fmtDate(d, { weekday: 'long', day: 'numeric', month: 'short', year: 'numeric' });

  function counts() {
    const c = { total: rows().length, present: 0, absent: 0, leave: 0, unmarked: 0 };
    for (const r of rows()) {
      const s = shownState(r);
      if (s === 'leave') c.leave++; else if (s === 'absent') c.absent++; else if (s === 'present') c.present++; else c.unmarked++;
    }
    return c;
  }

  // ---------------- render ----------------

  function render() {
    const el = st.el;
    if (!el || !el.isConnected) return;
    const write = canWrite();
    const today = todayIso();
    const d = st.data;
    const c = counts();
    const list = visible();
    const sites = [...new Set(rows().map(r => r.employee.site_id))].sort((a, b) => siteName(a).localeCompare(siteName(b)));
    const absentAt = (sid) => rows().filter(r => r.employee.site_id === sid && draftAbsent(r)).length;
    const sugg = write ? suggestions() : [];
    if (st.pick >= sugg.length) st.pick = 0;

    const groups = [];
    for (const r of list) {
      let g = groups[groups.length - 1];
      if (!g || g.site !== r.employee.site_id) groups.push(g = { site: r.employee.site_id, rows: [] });
      g.rows.push(r);
    }

    el.innerHTML = `<div class="dl-root">
      <div class="page-head"><div><h2><span aria-hidden="true">📝</span> Daily Attendance Log</h2></div></div>
      <div class="dl-bar">
        <button type="button" class="dl-step" id="prevDay" aria-label="Previous day">‹</button>
        <input type="date" id="dlDate" value="${esc(st.date)}" max="${today}" aria-label="Day to mark">
        <button type="button" class="dl-step" id="nextDay" aria-label="Next day"${st.date >= today ? ' disabled' : ''}>›</button>
        <button type="button" class="dl-quick" id="goYesterday">Yesterday</button>
        ${st.date !== today ? '<button type="button" class="dl-quick" id="goToday">Today</button>' : ''}
        <span class="dl-day">${esc(fmtLong(st.date))}</span>
      </div>
      ${d.off ? `<div class="notice dl-off"><span aria-hidden="true">📅</span> ${esc(d.holiday_name ? `Holiday: ${d.holiday_name}.` : 'This is a weekly day off.')}
        ${write ? `Save day marks only the absent list${st.includeOff ? ' and everyone else present' : ''}.
        <label class="toggle-label"><input type="checkbox" id="includeOff"${st.includeOff ? ' checked' : ''}> Mark everyone else present too</label>` : ''}</div>` : ''}
      ${write ? `<div class="dl-type">
        <div class="emp-row" style="margin-bottom:8px"><span class="t"><span aria-hidden="true">⌨️</span> Absent badges</span>
          <span class="s">Type a badge number or name, press Enter. Paste a list to add many. Everyone else is marked present.</span>
          <button type="button" class="btn btn-outline btn-small" id="sameBtn" style="margin-left:auto"><span aria-hidden="true">📋</span> Same as yesterday</button></div>
        <div class="ux-typebox" id="typeBox">
          <span aria-hidden="true">🔍</span>
          ${[...st.absent.keys()].map(id => rowOf(id)).filter(r => r && !isLeave(r)).map(r =>
            `<span class="tok">${esc(r.employee.staff_id)}<button type="button" class="tok-x" data-untok="${r.employee.id}" aria-label="Remove ${esc(r.employee.name)} from absent">✕</button></span>`).join('')}
          <input id="typeInput" class="dl-typein" value="${esc(st.typed)}" autocomplete="off" spellcheck="false" aria-label="Absent badge number or name"
            role="combobox" aria-expanded="${sugg.length > 0}" aria-controls="suggList"${sugg.length ? ` aria-activedescendant="sugg-${sugg[st.pick].employee.id}"` : ''}
            placeholder="${st.absent.size ? '' : 'e.g. 1088'}">
          <span class="kbd" aria-hidden="true">Enter</span>
        </div>
        <div id="typeMsg" class="s" role="status" style="margin-top:6px"></div>
        ${sugg.length ? `<div class="s" style="margin:6px 0">Matches as you type:</div>
          <div id="suggList" role="listbox" aria-label="Matches">${sugg.map((r, i) => `<div class="wrow${i === st.pick ? ' sel' : ''}" role="option" id="sugg-${r.employee.id}" data-sugg="${r.employee.id}" aria-selected="${i === st.pick}">
            <div class="ava" aria-hidden="true">${esc(initials(r.employee.name))}</div>
            <div class="grow"><div class="t">${esc(r.employee.name)} · ${esc(r.employee.staff_id)}</div><div class="s">${esc(siteName(r.employee.site_id))}${r.employee.position ? ' · ' + esc(r.employee.position) : ''}</div></div>
            ${i === st.pick ? '<span class="kbd" aria-hidden="true">Tab</span>' : ''}</div>`).join('')}</div>` : ''}
        <div class="s" style="margin-top:10px"><span class="kbd">P</span> present &nbsp; <span class="kbd">A</span> absent &nbsp; <span class="kbd">R</span> remark &nbsp;
          <span class="kbd">↑</span> <span class="kbd">↓</span> move &nbsp; <span class="kbd">Ctrl</span> + <span class="kbd">S</span> save day</div>
      </div>` : `<div class="notice" style="margin-bottom:14px"><span aria-hidden="true">👀</span> You can view the log. Managers and supervisors mark it.</div>`}
      <div class="dl-sites" role="group" aria-label="Sites">
        <button type="button" class="dl-chip${st.site === 'all' ? ' on' : ''}" data-site="all" aria-pressed="${st.site === 'all'}">All sites (${rows().length})${c.absent ? ` <span class="dl-n">${c.absent}</span>` : ''}</button>
        ${sites.map(s => { const n = absentAt(s); return `<button type="button" class="dl-chip${st.site === String(s) ? ' on' : ''}" data-site="${s}" aria-pressed="${st.site === String(s)}">${esc(siteName(s))} (${rows().filter(r => r.employee.site_id === s).length})${n ? ` <span class="dl-n">${n}<span class="sr-only"> absent</span></span>` : ''}</button>`; }).join('')}
      </div>
      <input type="search" id="dlSearch" class="emp-search" placeholder="Search name or badge no.…" aria-label="Search the daily log" value="${esc(st.q)}" style="margin-bottom:12px">
      ${!rows().length ? '<div class="card stub"><div class="stub-icon" aria-hidden="true">📝</div><div class="t">Nobody is working on this day</div><div class="s">Employees appear here from their joining date.</div></div>'
        : !list.length ? `<div class="card stub"><div class="t">Nothing found for “${esc(st.q)}”</div></div>`
        : groups.map(g => {
          const n = g.rows.filter(draftAbsent).length;
          return `<section class="dl-group" aria-label="${esc(siteName(g.site))}">
            <div class="dl-ghead"><strong>${esc(siteName(g.site))}</strong><span>${plural(g.rows.length, 'employee')}${n ? ` · <b class="dl-abs">${n} absent</b>` : ''}</span></div>
            <div class="dl-gbody">${g.rows.map(r => rowHtml(r, write)).join('')}</div></section>`;
        }).join('')}
      <div class="dl-foot">
        <div class="dl-sum" role="status"><strong>${c.total}</strong> employees · <span class="ok">${c.present} present</span> · <span class="bad">${c.absent} absent</span> · <span class="lv">${c.leave} leave</span>
          ${c.unmarked ? ` · <span class="muted">${c.unmarked} not marked${write && (!d.off || st.includeOff) ? ' (present on save)' : ''}</span>` : ''}${st.dirty ? ' · <span class="dirty">● unsaved</span>' : ''}</div>
        <a class="btn btn-outline" href="/api/export/daily?date=${esc(st.date)}" download><span aria-hidden="true">📥</span> Excel</a>
        ${write ? `<button type="button" class="btn btn-success" id="saveDay"${st.saving ? ' disabled' : ''}><span aria-hidden="true">💾</span> Save day</button>` : ''}
      </div>
    </div>`;
    bind();
  }

  function rowHtml(r, write) {
    const s = shownState(r);
    const e = r.employee;
    const label = { leave: '🌴 On leave', absent: '✖ Absent', present: '✓ Present', unmarked: '○ Not marked' }[s];
    const badge = write && s !== 'leave'
      ? `<button type="button" class="dl-st ${s}" data-toggle="${e.id}" aria-pressed="${s === 'absent'}" aria-label="${esc(e.name)}: ${s === 'absent' ? 'absent' : s === 'unmarked' ? 'not marked' : 'present'}. Mark ${s === 'absent' ? 'present' : 'absent'}">${label}</button>`
      : `<span class="dl-st ${s}">${label}</span>`;
    const saved = r.status !== null && !isLeave(r);
    return `<div class="dl-row ${s}" data-row="${e.id}" tabindex="${write ? (st.focusId === e.id ? 0 : -1) : -1}">
      <div class="grow"><div class="t">${esc(e.name)}</div><div class="s">${esc(e.staff_id)}${e.position ? ' · ' + esc(e.position) : ''}${r.source === 'manual' ? ' · edited by hand' : ''}</div>
        ${s === 'absent' ? (write ? `<input type="text" class="dl-remark" data-remark="${e.id}" maxlength="500" placeholder="Reason (optional)" aria-label="Reason ${esc(e.name)} is absent" value="${esc(st.absent.get(e.id) || '')}">`
          : st.absent.get(e.id) ? `<div class="s">${esc(st.absent.get(e.id))}</div>` : '') : ''}</div>
      ${badge}
      ${write && saved ? `<button type="button" class="dl-clear" data-clear="${e.id}" aria-label="Clear the saved mark for ${esc(e.name)}" title="Clear the saved mark">✕</button>` : ''}
    </div>`;
  }

  // ---------------- actions ----------------

  const setDirty = () => { st.dirty = true; };
  function markAbsent(id, on) {
    const r = rowOf(id);
    if (!r || isLeave(r)) return;
    if (on) { if (!st.absent.has(id)) st.absent.set(id, r.remark || ''); } else st.absent.delete(id);
    setDirty();
  }

  function msg(text) { const m = $('#typeMsg', st.el); if (m) m.textContent = text; }

  async function addTyped(text) {
    const sugg = suggestions();
    if (!text.includes('\n') && sugg.length) {
      const r = sugg[st.pick] || sugg[0];
      markAbsent(r.employee.id, true);
      st.typed = ''; st.pick = 0; render(); focusType();
      msg(`${r.employee.name} marked absent.`);
      return;
    }
    // Bare badge numbers are placed here (the server matches whole staff IDs only); names with notes go to the server's matcher.
    const rest = [];
    let placed = 0;
    for (const line of text.split(/\r?\n/)) {
      const r = badgeOf(line);
      if (r) { markAbsent(r.employee.id, true); placed++; } else if (line.trim()) rest.push(line);
    }
    try {
      const m = rest.length ? await api('POST', '/api/daily-log/match', { date: st.date, text: rest.join('\n') }) : { matched: [], ambiguous: [], not_found: [] };
      for (const x of m.matched) { markAbsent(x.employee_id, true); if (x.note) st.absent.set(x.employee_id, x.note); }
      st.typed = ''; render(); focusType();
      const parts = [];
      const n = placed + m.matched.length;
      if (n) parts.push(`${plural(n, 'employee')} marked absent`);
      if (m.ambiguous.length) parts.push(`${m.ambiguous.length} matched more than one person: ${m.ambiguous.map(a => `“${a.line}”`).join(', ')}`);
      if (m.not_found.length) parts.push(`not found: ${m.not_found.map(t => `“${t}”`).join(', ')}`);
      msg(parts.length ? cap(parts.join('; ')) + '.' : `Nothing found for “${text.trim()}”.`);
    } catch (e) { msg(e.message); }
  }

  function focusType() { const i = $('#typeInput', st.el); if (i) { i.focus(); i.setSelectionRange(i.value.length, i.value.length); } }

  async function sameAsYesterday() {
    try {
      const cal = await api('GET', `/api/calendar?from=${addDaysIso(st.date, -14)}&to=${addDaysIso(st.date, -1)}`);
      const prev = [...cal].reverse().find(x => !x.off);
      if (!prev) return toast('No working day in the last two weeks.', 'warning');
      const log = await api('GET', `/api/daily-log?date=${prev.date}`);
      const was = log.rows.filter(r => r.state === 'absent');
      let n = 0;
      for (const r of was) {
        const here = rowOf(r.employee.id);
        if (here && !isLeave(here) && !st.absent.has(r.employee.id)) { st.absent.set(r.employee.id, r.remark || ''); n++; }
      }
      if (n) setDirty();
      render(); focusType();
      msg(was.length ? `Copied ${plural(n, 'absent employee')} from ${fmtLong(prev.date)}${n < was.length ? ` (${was.length - n} already absent or not working today)` : ''}.`
        : `Nobody was absent on ${fmtLong(prev.date)}.`);
    } catch (e) { toast(e.message, 'error'); }
  }

  async function saveDay() {
    if (st.saving) return;
    st.saving = true; render();
    try {
      // present_rest never overwrites a hand-edited record, so a hand-edited absent that is now present gets its own edit
      for (const r of rows()) {
        if (r.source === 'manual' && r.status === 'absent' && !isLeave(r) && !st.absent.has(r.employee.id)) {
          await api('PATCH', `/api/attendance/${r.employee.id}/${st.date}`, { status: 'present' });
        }
      }
      const absent = [...st.absent].filter(([id]) => rowOf(id) && !isLeave(rowOf(id))).map(([employee_id, remark]) => ({ employee_id, remark: remark.trim() || null }));
      const out = await api('POST', '/api/daily-log', { date: st.date, absent, present_rest: true, include_off_day: st.includeOff });
      await load(st.date);
      toast(`Saved ${fmtLong(st.date)}: ${out.present} present, ${out.absent} absent` + (out.leave ? `, ${out.leave} on leave` : '') + (out.unchanged ? `, ${out.unchanged} edited by hand kept` : ''));
    } catch (e) { toast(e.message, 'error'); }
    st.saving = false; render();
  }

  async function clearMark(id) {
    const r = rowOf(id);
    try {
      const old = await api('DELETE', `/api/attendance/${id}/${st.date}`);
      const date = st.date;
      await load(date); render();
      toast(`Cleared the mark for ${r.employee.name}`, 'success', async () => {
        try { await api('PATCH', `/api/attendance/${id}/${date}`, { status: old.status, remark: old.remark }); if (st.date === date) { await load(date); render(); } toast('Mark put back'); }
        catch (e) { toast(e.message, 'error'); }
      });
    } catch (e) { toast(e.message, 'error'); }
  }

  async function goTo(date) {
    if (!date || date === st.date) return;
    if (st.dirty && !confirm('This day has unsaved changes. Leave without saving?')) { render(); return; }
    if (date > todayIso()) date = todayIso();
    st.el.querySelector('.dl-root').setAttribute('aria-busy', 'true');
    await loadInto(st.el, () => load(date), render);
  }

  function focusRow(id) {
    st.focusId = id;
    for (const x of st.el.querySelectorAll('[data-row]')) x.tabIndex = Number(x.dataset.row) === id ? 0 : -1;
    const row = st.el.querySelector(`[data-row="${id}"]`);
    if (row) { row.focus(); row.scrollIntoView({ block: 'nearest' }); }
  }

  function bind() {
    const el = st.el;
    $('#prevDay', el).onclick = () => goTo(addDaysIso(st.date, -1));
    $('#nextDay', el).onclick = () => goTo(addDaysIso(st.date, 1));
    $('#goYesterday', el).onclick = () => goTo(addDaysIso(todayIso(), -1));
    const gt = $('#goToday', el); if (gt) gt.onclick = () => goTo(todayIso());
    $('#dlDate', el).onchange = (ev) => goTo(ev.target.value);
    const inc = $('#includeOff', el); if (inc) inc.onchange = (ev) => { st.includeOff = ev.target.checked; render(); };
    for (const b of el.querySelectorAll('[data-site]')) b.onclick = () => { st.site = b.dataset.site; render(); };
    $('#dlSearch', el).oninput = (ev) => { st.q = ev.target.value; render(); const s = $('#dlSearch', st.el); s.focus(); s.setSelectionRange(s.value.length, s.value.length); };
    for (const b of el.querySelectorAll('[data-toggle]')) b.onclick = () => { const id = Number(b.dataset.toggle); markAbsent(id, !st.absent.has(id)); st.focusId = id; render(); focusRow(id); };
    for (const b of el.querySelectorAll('[data-clear]')) b.onclick = () => clearMark(Number(b.dataset.clear));
    for (const i of el.querySelectorAll('[data-remark]')) i.oninput = () => { st.absent.set(Number(i.dataset.remark), i.value); if (!st.dirty) { setDirty(); const s = $('.dl-sum', st.el); if (s) s.insertAdjacentHTML('beforeend', ' · <span class="dirty">● unsaved</span>'); } };
    for (const b of el.querySelectorAll('[data-untok]')) b.onclick = () => { markAbsent(Number(b.dataset.untok), false); render(); focusType(); };
    for (const o of el.querySelectorAll('[data-sugg]')) o.onclick = () => { markAbsent(Number(o.dataset.sugg), true); st.typed = ''; render(); focusType(); };
    for (const r of el.querySelectorAll('[data-row]')) r.onfocus = () => { st.focusId = Number(r.dataset.row); };
    const same = $('#sameBtn', el); if (same) same.onclick = sameAsYesterday;
    const save = $('#saveDay', el); if (save) save.onclick = saveDay;

    const ti = $('#typeInput', el);
    if (!ti) return;
    ti.oninput = () => { st.typed = ti.value; st.pick = 0; render(); focusType(); };
    ti.onpaste = (ev) => {
      const text = ev.clipboardData.getData('text');
      if (!/\n/.test(text.trim())) return; // one line: type it as usual
      ev.preventDefault();
      addTyped(text);
    };
    ti.onkeydown = (ev) => {
      const sugg = suggestions();
      if ((ev.key === 'ArrowDown' || ev.key === 'ArrowUp') && sugg.length) {
        ev.preventDefault();
        st.pick = (st.pick + (ev.key === 'ArrowDown' ? 1 : sugg.length - 1)) % sugg.length;
        render(); focusType();
      } else if ((ev.key === 'Enter' || (ev.key === 'Tab' && sugg.length)) && st.typed.trim()) {
        ev.preventDefault();
        addTyped(st.typed);
      } else if (ev.key === 'Backspace' && !ti.value && st.absent.size) {
        const last = [...st.absent.keys()].pop();
        markAbsent(last, false); render(); focusType();
      }
    };
  }

  // Row keys: P present, A absent, R remark, arrows move, Ctrl+S saves the day (anywhere on this screen).
  document.addEventListener('keydown', (ev) => {
    if (location.hash !== '#/daily-log' || !st.el || !st.el.isConnected || !canWrite()) return;
    if ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === 's') { ev.preventDefault(); saveDay(); return; }
    const row = ev.target.closest && ev.target.closest('[data-row]');
    if (!row || ev.target !== row || ev.ctrlKey || ev.metaKey || ev.altKey) return;
    const id = Number(row.dataset.row);
    const k = ev.key.toLowerCase();
    if (k === 'p' || k === 'a') { ev.preventDefault(); markAbsent(id, k === 'a'); render(); focusRow(id); }
    else if (k === 'r') { ev.preventDefault(); markAbsent(id, true); render(); const i = st.el.querySelector(`[data-remark="${id}"]`); if (i) i.focus(); }
    else if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') {
      ev.preventDefault();
      const ids = [...st.el.querySelectorAll('[data-row]')].map(x => Number(x.dataset.row));
      const next = ids[ids.indexOf(id) + (ev.key === 'ArrowDown' ? 1 : -1)];
      if (next !== undefined) focusRow(next);
    }
  });

  window.Screens = window.Screens || {};
  window.Screens['daily-log'] = {
    async show(el) {
      st.el = el;
      if (!st.data) el.innerHTML = '<p class="s">Loading the daily log…</p>';
      // A link from the dashboard names a day (openOn); Refresh keeps an unsaved draft; otherwise today.
      const want = this.openOn; this.openOn = null;
      const date = st.dirty ? st.date : want || todayIso();
      if (st.dirty && st.date === date) return render();
      await loadInto(el, () => load(date), render);
    },
  };
})();
