'use strict';
// Employees screen (4b): status bar, saved views, filters, Columns, cards grouped by site, the side panel
// (view and edit), and bulk select with Undo. Uses api(), esc(), $, me and toast() from js/app.js.
// Search, filters, counts and grouping run in the page on the full list: the server pages and filters,
// but cannot count per status or group by site.

(() => {
  const RENDER_CAP = 200; // shortcut: renders at most this many cards per "Show more"; move to virtual scrolling if lists past ~2000 feel slow
  const BAR_COLORS = ['#4E2A84', '#0F766E', '#B45309', '#1D4ED8', '#9D174D', '#374151'];
  const GROUP_ICON = { working: '✅', inactive: '⏸️', offboarded: '🚪' };

  const st = {
    loaded: false, all: [], statuses: [], sites: [], schema: null, lists: {}, views: [], leavesToday: new Map(),
    q: '', status: 'all', filters: {}, columns: null, viewId: null,
    selected: new Set(), collapsed: new Set(), open: null, mode: 'view', limit: RENDER_CAP,
    undo: null, // { token, expires, label }
    el: null, opener: null, saving: false, columnsOpen: false,
  };

  const canWrite = () => me && me.user && me.user.role !== 'viewer';
  const initials = (n) => String(n || '?').trim().split(/\s+/).slice(0, 2).map(w => w[0]).join('').toUpperCase();
  const siteName = (id) => (st.sites.find(s => s.id === id) || {}).name || '';
  const statusOf = (v) => st.statuses.find(s => s.value === v) || { value: v, label: v, group: 'inactive' };
  const customDefs = () => (st.schema ? st.schema.custom : []);
  const todayIso = () => new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10);
  const fmtDate = (d) => {
    if (!d) return '';
    const t = new Date(d.slice(0, 10) + 'T00:00:00');
    return isNaN(t) ? d : t.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
  };
  const show = (def, v) => {
    if (v === null || v === undefined || v === '') return '';
    if (def.type === 'date') return fmtDate(v);
    if (def.type === 'yesno') return v ? 'Yes' : 'No';
    if (def.type === 'ref' && def.ref === 'site') return siteName(v);
    if (def.type === 'ref' && def.ref === 'employee') return (st.all.find(e => e.id === v) || {}).name || `#${v}`;
    if (def.list === 'statuses') return statusOf(v).label;
    return String(v);
  };
  // A status with its own colour (Settings) tints its button and pills; others use their group's colour.
  const tint = (s) => (s.color ? `style="--sc:${esc(s.color)};--sb:color-mix(in srgb, ${esc(s.color)} 14%, transparent)"` : '');
  const defaultColumns = () => customDefs().filter(f => f.show_list).map(f => f.key);
  const columns = () => (st.columns || defaultColumns()).filter(k => customDefs().some(f => f.key === k)); // archived keys drop out

  // ---------------- data ----------------

  async function load() {
    const [statuses, sites, schema, views] = await Promise.all([
      api('GET', '/api/statuses'), api('GET', '/api/sites?size=500&sort=name'), api('GET', '/api/schema/employee'), api('GET', '/api/views?entity=employee'),
    ]);
    const listNames = [...new Set(schema.core.filter(d => d.type === 'list' && d.list !== 'statuses').map(d => d.list))];
    const lists = await Promise.all(listNames.map(n => api('GET', `/api/lists/${n}`)));
    const all = [];
    for (let page = 1; ; page++) {
      const r = await api('GET', `/api/employees?size=500&page=${page}&sort=name`);
      all.push(...r.items);
      if (all.length >= r.total || !r.items.length) break;
    }
    const t = todayIso();
    const leaves = await api('GET', `/api/leaves?from=${t}&to=${t}&status=approved`);
    Object.assign(st, {
      statuses, sites: sites.items, schema, views, all, loaded: true,
      lists: Object.fromEntries(listNames.map((n, i) => [n, lists[i].map(v => v.value)])),
      leavesToday: new Map(leaves.map(l => [l.employee_id, l])),
    });
    for (const id of [...st.selected]) if (!all.some(e => e.id === id)) st.selected.delete(id);
  }

  function matches(e) {
    if (st.status !== 'all' && e.status !== st.status) return false;
    for (const [k, v] of Object.entries(st.filters)) {
      if (v === '' || v === undefined) continue;
      const val = k in e ? e[k] : e.custom[k];
      if (String(val ?? '') !== String(v)) return false;
    }
    if (!st.q) return true;
    const q = st.q.toLowerCase();
    const hay = [e.name, e.staff_id, e.position, e.shift, e.vendor, siteName(e.site_id), statusOf(e.status).label, ...Object.values(e.custom)];
    return hay.some(v => v !== null && v !== undefined && String(v).toLowerCase().includes(q));
  }
  const filtered = () => st.all.filter(matches);

  // ---------------- render ----------------

  function render() {
    const el = st.el;
    if (!el || !el.isConnected) return;
    const list = filtered();
    const write = canWrite();
    const filterDefs = [
      ...st.schema.core.filter(d => d.key === 'site_id' || d.key === 'position'),
      ...customDefs().filter(f => f.show_filter && (f.type === 'select' || f.type === 'yesno')),
    ];
    const optionsFor = (d) => d.key === 'site_id' ? st.sites.map(s => [s.id, s.name])
      : d.type === 'yesno' ? [['true', 'Yes'], ['false', 'No']]
      : (d.type === 'list' ? st.lists[d.list] || [] : d.options || []).map(v => [v, v]);
    const counts = new Map();
    for (const e of st.all) counts.set(e.status, (counts.get(e.status) || 0) + 1);
    const panelOpen = st.open !== null;

    el.innerHTML = `
      <div class="page-head">
        <div><h2><span aria-hidden="true">👥</span> Employees</h2>
          ${panelOpen ? '<p>↑ ↓ moves through the list, the panel follows · Esc closes</p>' : ''}</div>
        <div class="emp-row" style="margin:0">
          <div class="pop"><button type="button" class="btn btn-outline" id="colBtn" aria-expanded="${st.columnsOpen}" aria-haspopup="true"><span aria-hidden="true">⚙️</span> Columns</button>
            ${st.columnsOpen ? `<div class="pop-card" role="group" aria-label="Columns on the cards"><span class="ux-label">Show on cards</span>
              ${customDefs().map(f => `<label><input type="checkbox" data-col="${esc(f.key)}"${columns().includes(f.key) ? ' checked' : ''}> ${esc(f.label)}</label>`).join('') || '<p class="s" style="padding:6px 8px">No custom fields yet. Add them in Settings.</p>'}
            </div>` : ''}</div>
          <a class="btn btn-info" href="/api/export/employees" download><span aria-hidden="true">📥</span> Export Excel</a>
          ${write ? `<a class="btn" style="background:#7C3AED" href="#/import"><span aria-hidden="true">📤</span> Import Excel</a>
          <button type="button" class="btn btn-success" id="addBtn">+ Add employee</button>` : ''}
        </div>
      </div>
      <input id="employeeSearchInput" class="emp-search" type="search" value="${esc(st.q)}" aria-label="Search the employee list"
        placeholder="Search by name, badge no., phone, site, position…">
      <div class="emp-count" role="status">Showing ${list.length} of ${st.all.length} employees${panelOpen ? '' : ', grouped by site'}</div>
      <div class="emp-row" aria-label="Saved views" role="group">
        <span class="ux-label" style="margin-right:4px">Views</span>
        <button type="button" class="chip${st.viewId === null ? ' on' : ''}" data-view="all" aria-pressed="${st.viewId === null}"><span aria-hidden="true">👥</span> All employees</button>
        ${st.views.map(v => `<span class="chip${st.viewId === v.id ? ' on' : ''}"><button type="button" class="link-btn" style="all:unset;cursor:pointer" data-view="${v.id}" aria-pressed="${st.viewId === v.id}">${esc(v.name)}</button>
          <button type="button" class="x" data-delview="${v.id}" aria-label="Delete view ${esc(v.name)}">✕</button></span>`).join('')}
        ${st.naming ? `<form class="chip dashed" id="viewForm"><input id="viewName" maxlength="60" aria-label="View name" placeholder="Name this view"><button type="submit" class="x" style="opacity:1;font-weight:700">Save</button></form>`
          : '<button type="button" class="chip dashed" id="saveView">+ Save this view</button>'}
      </div>
      ${filterDefs.length ? `<div class="emp-row" role="group" aria-label="Filters">
        ${filterDefs.map(d => `<select class="emp-filter" data-filter="${esc(d.key)}" aria-label="Filter by ${esc(d.label)}">
          <option value="">${esc(d.label)}: all</option>
          ${optionsFor(d).map(([v, l]) => `<option value="${esc(v)}"${String(st.filters[d.key] ?? '') === String(v) ? ' selected' : ''}>${esc(l)}</option>`).join('')}
        </select>`).join('')}</div>` : ''}
      <div class="emp-row" role="group" aria-label="Status">
        <button type="button" class="status-btn${st.status === 'all' ? ' on' : ''}" data-status="all" aria-pressed="${st.status === 'all'}">All (${st.all.length})</button>
        ${st.statuses.map(s => `<button type="button" class="status-btn g-${esc(s.group)}${st.status === s.value ? ' on' : ''}" data-status="${esc(s.value)}" aria-pressed="${st.status === s.value}"
          ${tint(s)}><span aria-hidden="true">${GROUP_ICON[s.group] || ''}</span> ${esc(s.label)} (${counts.get(s.value) || 0})</button>`).join('')}
      </div>
      <div id="empList" class="${st.selected.size ? 'has-bulk' : ''}">${panelOpen ? splitHtml(list) : cardsHtml(list)}</div>
      ${write && st.selected.size ? bulkHtml() : ''}`;
    bind(list);
  }

  function cardsHtml(list) {
    if (!list.length) return `<div class="card stub"><div class="t">${st.all.length ? 'No employees match' : 'No employees yet'}</div>
      <div class="s">${st.q ? `Nothing found for “${esc(st.q)}”.` : st.all.length ? 'Try another status, filter or view.' : 'Add one, or import your Excel sheet.'}</div></div>`;
    const groups = new Map();
    for (const e of list) { const k = e.site_id ?? 0; if (!groups.has(k)) groups.set(k, []); groups.get(k).push(e); }
    const order = [...groups.keys()].sort((a, b) => (a === 0) - (b === 0) || siteName(a).localeCompare(siteName(b)));
    let left = st.limit, html = '';
    for (const k of order) {
      const rows = groups.get(k);
      const open = !st.collapsed.has(k);
      const colour = BAR_COLORS[(st.sites.findIndex(s => s.id === k) + BAR_COLORS.length) % BAR_COLORS.length];
      html += `<button type="button" class="site-bar" style="--bar:${k === 0 ? '#6B7280' : colour}" data-group="${k}" aria-expanded="${open}">
        <span aria-hidden="true">🏗️</span><span>${esc(k === 0 ? 'No site' : siteName(k))}</span>
        <span class="n">${rows.length} employee${rows.length === 1 ? '' : 's'}</span><span class="arrow" aria-hidden="true">▼</span></button>`;
      if (!open) continue;
      for (const e of rows) { if (left-- <= 0) break; html += cardHtml(e); }
      if (left <= 0) break;
    }
    if (list.length > st.limit) html += `<button type="button" class="btn btn-outline emp-more" id="moreBtn">Show more (${list.length - st.limit} left)</button>`;
    return html;
  }

  function pills(e) {
    const s = statusOf(e.status);
    const leave = st.leavesToday.get(e.id);
    return `<span class="pill g-${esc(s.group)}${s.color ? ' tinted' : ''}" ${tint(s)}><span aria-hidden="true">${GROUP_ICON[s.group] || ''}</span> ${esc(s.label)}</span>
      ${leave ? `<span class="pill badge-leave"><span aria-hidden="true">🌴</span> On leave until ${esc(fmtDate(leave.to_date))}</span>` : ''}`;
  }

  function cardHtml(e) {
    const write = canWrite();
    const defs = customDefs();
    const cols = columns().map(k => defs.find(f => f.key === k)).filter(Boolean)
      .map(f => `<strong>${esc(f.label)}:</strong> <span class="v">${esc(show(f, e.custom[f.key])) || '—'}</span>`);
    const core = [
      `<strong>Site:</strong> ${esc(siteName(e.site_id)) || '—'}`,
      `<strong>Position:</strong> <span class="v">${esc(e.position) || '—'}</span>`,
      e.joining_date ? `<span aria-hidden="true">📅</span> <strong>Joined:</strong> <span class="v">${esc(fmtDate(e.joining_date))}</span>` : '',
    ].filter(Boolean);
    const sep = '<span class="sep" aria-hidden="true">|</span>';
    return `<article class="emp-card${st.selected.has(e.id) ? ' sel' : ''}" data-id="${e.id}" aria-label="${esc(e.name)}">
      <div class="emp-hdr">
        ${write ? `<input type="checkbox" data-pick="${e.id}" aria-label="Select ${esc(e.name)}"${st.selected.has(e.id) ? ' checked' : ''}>` : ''}
        <div class="emp-ava" aria-hidden="true">${esc(initials(e.name))}</div>
        <div class="grow"><h3 class="emp-name"><button type="button" class="link-btn" style="all:unset;cursor:pointer" data-openid="${e.id}">${esc(e.name)}</button></h3>
          <div class="emp-sub"><strong>${esc(e.staff_id)}</strong>${e.position ? ' · ' + esc(e.position) : ''}</div></div>
        ${write ? `<button type="button" class="emp-edit" data-editid="${e.id}" aria-label="Edit ${esc(e.name)}"><span aria-hidden="true">✏️</span> Edit</button>` : ''}
      </div>
      <div class="emp-body">
        <p>${core.join(sep)}</p>
        ${cols.length ? `<p>${cols.join(sep)}</p>` : ''}
        <div class="emp-pills">${pills(e)}<span class="since">Since ${esc(fmtDate(e.status_since))}</span></div>
      </div></article>`;
  }

  function splitHtml(list) {
    const rows = list.slice(0, st.limit).map(e => `<button type="button" class="wrow${st.open === e.id ? ' sel' : ''}" data-openid="${e.id}" aria-current="${st.open === e.id}">
      <div class="ava" aria-hidden="true">${esc(initials(e.name))}</div>
      <div class="grow"><div class="t">${esc(e.name)}</div><div class="s">${[e.staff_id, e.position, siteName(e.site_id)].filter(Boolean).map(esc).join(' · ')}</div></div>
      ${pills(e)}</button>`).join('');
    return `<div class="ux-split"><div class="ux-list" role="list" aria-label="Employees">${rows || '<p class="s">No employees match.</p>'}
      ${list.length > st.limit ? `<button type="button" class="btn btn-outline emp-more" id="moreBtn">Show more (${list.length - st.limit} left)</button>` : ''}</div>
      <aside class="ux-panel" id="panel" aria-label="Employee panel" tabindex="-1"><p class="s">Loading…</p></aside></div>`;
  }

  function bulkHtml() {
    const n = st.selected.size;
    return `<div class="ux-bulkbar" role="toolbar" aria-label="${n} employees selected"><b>${n} selected</b><span class="sep" aria-hidden="true">|</span>
      <button type="button" class="act" data-bulk="site_id"><span aria-hidden="true">🔁</span> Move site</button>
      <button type="button" class="act" data-bulk="status"><span aria-hidden="true">🔘</span> Status</button>
      <button type="button" class="x" id="clearSel" aria-label="Clear selection">✕</button></div>`;
  }

  // ---------------- events ----------------

  function bind(list) {
    const el = st.el;
    const search = $('#employeeSearchInput', el);
    search.oninput = () => {
      st.q = search.value.trim(); st.limit = RENDER_CAP; st.selected.clear();
      const pos = search.selectionStart;
      render();
      const again = $('#employeeSearchInput', st.el); again.focus(); again.setSelectionRange(pos, pos);
    };
    el.querySelectorAll('[data-status]').forEach(b => b.onclick = () => { st.status = b.dataset.status; changed(); });
    el.querySelectorAll('[data-filter]').forEach(s => s.onchange = () => { st.filters[s.dataset.filter] = s.value; changed(); });
    el.querySelectorAll('[data-group]').forEach(b => b.onclick = () => {
      const k = Number(b.dataset.group); st.collapsed.has(k) ? st.collapsed.delete(k) : st.collapsed.add(k); render();
    });
    const more = $('#moreBtn', el); if (more) more.onclick = () => { st.limit += RENDER_CAP; render(); };
    $('#colBtn', el).onclick = () => { st.columnsOpen = !st.columnsOpen; render(); $('#colBtn', st.el).focus(); };
    el.querySelectorAll('[data-col]').forEach(c => c.onchange = () => {
      const keys = new Set(columns());
      c.checked ? keys.add(c.dataset.col) : keys.delete(c.dataset.col);
      st.columns = customDefs().map(f => f.key).filter(k => keys.has(k)); // keep the field order
      render(); const again = st.el.querySelector(`[data-col="${CSS.escape(c.dataset.col)}"]`); if (again) again.focus();
    });

    // views
    el.querySelectorAll('[data-view]').forEach(b => b.onclick = () => applyView(b.dataset.view === 'all' ? null : Number(b.dataset.view)));
    el.querySelectorAll('[data-delview]').forEach(b => b.onclick = async () => {
      const id = Number(b.dataset.delview);
      try { await api('DELETE', `/api/views/${id}`); st.views = st.views.filter(v => v.id !== id); if (st.viewId === id) st.viewId = null; render(); }
      catch (e) { toast(e.message, 'error'); }
    });
    const sv = $('#saveView', el); if (sv) sv.onclick = () => { st.naming = true; render(); $('#viewName', st.el).focus(); };
    const vf = $('#viewForm', el);
    if (vf) {
      $('#viewName', el).onkeydown = (ev) => { if (ev.key === 'Escape') { ev.stopPropagation(); st.naming = false; render(); } };
      vf.onsubmit = async (ev) => {
        ev.preventDefault();
        const name = $('#viewName', el).value.trim();
        if (!name) return;
        try {
          const v = await api('POST', '/api/views', { entity: 'employee', name, query: currentQuery() });
          st.views.push(v); st.viewId = v.id; st.naming = false; render();
          toast(`Saved the view “${name}”`, 'success');
        } catch (e) { toast(e.message, 'error'); }
      };
    }

    // cards and rows
    el.querySelectorAll('[data-pick]').forEach(c => c.onchange = () => {
      const id = Number(c.dataset.pick); c.checked ? st.selected.add(id) : st.selected.delete(id);
      render(); const again = st.el.querySelector(`[data-pick="${id}"]`); if (again) again.focus();
    });
    el.querySelectorAll('.emp-card').forEach(card => card.onclick = (ev) => {
      if (ev.target.closest('input,button,a')) return;
      openPanel(Number(card.dataset.id), 'view', card.querySelector('[data-openid]'));
    });
    el.querySelectorAll('[data-openid]').forEach(b => b.onclick = () => openPanel(Number(b.dataset.openid), 'view', b));
    el.querySelectorAll('[data-editid]').forEach(b => b.onclick = () => openPanel(Number(b.dataset.editid), 'edit', b));
    const add = $('#addBtn', el); if (add) add.onclick = () => openPanel('new', 'edit', add);

    // bulk
    const clear = $('#clearSel', el); if (clear) clear.onclick = () => { st.selected.clear(); render(); };
    el.querySelectorAll('[data-bulk]').forEach(b => b.onclick = () => bulkMenu(b.dataset.bulk, b));

    if (st.open !== null) drawPanel();
  }

  // A new status, filter, search or view starts a fresh selection.
  function changed() { st.limit = RENDER_CAP; st.selected.clear(); st.viewId = null; render(); }

  const currentQuery = () => ({ q: st.q, status: st.status, filters: { ...st.filters }, columns: st.columns });

  function applyView(id) {
    const v = st.views.find(x => x.id === id);
    const q = v ? v.query : {};
    const known = new Set([...st.schema.core.map(d => d.key), ...customDefs().map(f => f.key)]);
    st.q = typeof q.q === 'string' ? q.q : '';
    st.status = typeof q.status === 'string' && (q.status === 'all' || st.statuses.some(s => s.value === q.status)) ? q.status : 'all';
    st.filters = Object.fromEntries(Object.entries(q.filters || {}).filter(([k]) => known.has(k)));
    st.columns = Array.isArray(q.columns) ? q.columns : null;
    st.viewId = v ? v.id : null; st.selected.clear(); st.limit = RENDER_CAP;
    render();
  }

  // ---------------- side panel ----------------

  function openPanel(id, mode, opener) {
    st.open = id; st.mode = mode; st.opener = opener ? (opener.dataset.openid || opener.dataset.editid || opener.id) : null;
    st.columnsOpen = false;
    render();
    const p = $('#panel', st.el); if (p) p.focus();
  }

  function closePanel() {
    const back = st.opener;
    st.open = null; st.mode = 'view';
    render();
    const target = back && (st.el.querySelector(`[data-openid="${back}"]`) || st.el.querySelector(`#${CSS.escape(back)}`));
    if (target) target.focus();
  }

  let drawSeq = 0;
  async function drawPanel() {
    const panel = $('#panel', st.el);
    if (!panel) return;
    const seq = ++drawSeq;
    if (st.open === 'new') return drawForm(panel, null);
    let e, leaves, events;
    try {
      [e, leaves, events] = await Promise.all([
        api('GET', `/api/employees/${st.open}`), api('GET', `/api/leaves?employee_id=${st.open}`), api('GET', `/api/employees/${st.open}/events`),
      ]);
    } catch (err) { panel.innerHTML = `<p class="panel-error" role="alert">${esc(err.message)}</p>`; return; }
    if (seq !== drawSeq || !panel.isConnected) return; // the user moved on
    if (st.mode === 'edit') return drawForm(panel, e);
    const core = st.schema.core.filter(d => !['staff_id', 'name', 'status', 'replacement_type', 'no_replacement_needed'].includes(d.key));
    const kv = (label, value) => `<div class="ux-kv"><span>${esc(label)}</span><b>${esc(value)}</b></div>`;
    const details = core.map(d => [d.label, show(d, e[d.key])]).filter(([, v]) => v).map(([l, v]) => kv(l, v)).join('');
    const sections = st.schema.sections.map(sec => {
      const rows = customDefs().filter(f => f.section === sec).map(f => [f.label, show(f, e.custom[f.key])]).filter(([, v]) => v).map(([l, v]) => kv(l, v)).join('');
      return rows ? `<div class="card"><h3>${esc(st.schema.sections.length === 1 && sec === 'Details' ? 'Custom fields' : sec)}</h3>${rows}</div>` : '';
    }).join('');
    const leaveRows = leaves.slice(-5).reverse().map(l => kv(`${l.type} · ${fmtDate(l.from_date)}${l.to_date !== l.from_date ? ' – ' + fmtDate(l.to_date) : ''} · ${l.days} day${l.days === 1 ? '' : 's'}`,
      l.status === 'cancelled' ? 'Cancelled' : l.to_date < todayIso() ? 'Completed' : 'Approved')).join('');
    const eventText = (v) => {
      const lab = { status: 'Status', site: 'Site', position: 'Position', shift: 'Shift' }[v.type];
      const val = (x) => v.type === 'site' ? siteName(Number(x)) || '—' : v.type === 'status' ? statusOf(x).label : (x || '—');
      if (lab) return `${lab}: ${val(v.from_value)} → ${val(v.to_value)}`;
      return { created: 'Added', deleted: 'Deleted', restored: 'Restored', leave_added: 'Leave added', leave_cancelled: 'Leave cancelled' }[v.type] || v.type;
    };
    const timeline = events.slice(0, 8).map(v => `<div class="ux-kv"><span>${esc(fmtDate(v.effective_date))}</span><b>${esc(eventText(v))}${v.note ? `<br><span class="s">${esc(v.note)}</span>` : ''}</b></div>`).join('');
    panel.innerHTML = `
      <div style="display:flex;justify-content:space-between;align-items:center;gap:8px"><span class="s">${esc(e.staff_id)}</span>
        <button type="button" class="kbd" id="panelClose" aria-label="Close panel">Esc</button></div>
      <div style="display:flex;gap:12px;align-items:center"><div class="ava" style="width:56px;height:56px;font-size:20px" aria-hidden="true">${esc(initials(e.name))}</div>
        <div class="grow"><h3 class="t" style="font-size:18px">${esc(e.name)}</h3><div style="display:flex;gap:6px;margin-top:4px;flex-wrap:wrap">${pills(e)}</div>
        <div class="s" style="margin-top:4px">Since ${esc(fmtDate(e.status_since))}</div></div></div>
      <div class="card"><h3>Details</h3>${details || '<p class="s">Nothing else filled in yet.</p>'}</div>
      ${sections}
      <div class="card"><h3>Leave</h3>${leaveRows || '<p class="s">No leave on record.</p>'}</div>
      <div class="card"><h3>Timeline</h3>${timeline || '<p class="s">No history yet.</p>'}</div>
      ${canWrite() ? '<div class="panel-actions"><button type="button" class="btn btn-success" style="flex:1" id="panelEdit"><span aria-hidden="true">✏️</span> Edit employee</button></div>' : ''}`;
    $('#panelClose', panel).onclick = closePanel;
    const pe = $('#panelEdit', panel); if (pe) pe.onclick = () => { st.mode = 'edit'; drawPanel(); };
  }

  // One input per field type; values come back in the API's own types.
  function input(def, value, id) {
    const v = value ?? '';
    const req = def.required ? ' required' : '';
    const opts = (pairs) => `<select id="${id}"${req}><option value=""></option>${pairs.map(([o, l]) => `<option value="${esc(o)}"${String(v) === String(o) ? ' selected' : ''}>${esc(l)}</option>`).join('')}</select>`;
    if (def.key === 'site_id') return opts(st.sites.map(s => [s.id, s.name]));
    if (def.list === 'statuses') return opts(st.statuses.map(s => [s.value, s.label]));
    if (def.type === 'list') return opts((st.lists[def.list] || []).map(x => [x, x]));
    if (def.type === 'select') return opts((def.options || []).map(x => [x, x]));
    if (def.type === 'yesno') return `<label class="check"><input type="checkbox" id="${id}"${value ? ' checked' : ''}> ${esc(def.label)}</label>`;
    if (def.type === 'longtext') return `<textarea id="${id}" rows="3"${req}>${esc(v)}</textarea>`;
    const type = { number: 'number', date: 'date', phone: 'tel', email: 'email' }[def.type] || 'text';
    return `<input id="${id}" type="${type}" value="${esc(v)}"${type === 'number' ? ' step="any"' : ''}${req}>`;
  }
  function read(def, id) {
    const node = document.getElementById(id);
    if (def.type === 'yesno') return node.checked;
    const raw = node.value.trim();
    if (raw === '') return null;
    if (def.type === 'number' || def.type === 'ref') return Number(raw);
    return raw;
  }

  function drawForm(panel, e) {
    const core = st.schema.core.filter(d => !['replaces_id', 'replacement_type'].includes(d.key));
    const group = (d, id, value) => d.type === 'yesno' ? `<div class="form-group">${input(d, value, id)}</div>`
      : `<div class="form-group"><label for="${id}">${esc(d.label)}${d.required ? ' *' : ''}</label>${input(d, value, id)}</div>`;
    panel.innerHTML = `
      <div style="display:flex;justify-content:space-between;align-items:center;gap:8px"><h3 class="t" style="font-size:18px">${e ? `Edit ${esc(e.name)}` : 'Add employee'}</h3>
        <button type="button" class="kbd" id="panelClose" aria-label="Close panel">Esc</button></div>
      <form class="panel-form" id="empForm" novalidate>
        <div class="card"><h3>Details</h3>${core.map((d, i) => group(d, 'cf' + i, e ? e[d.key] : (d.key === 'status' ? 'active' : null))).join('')}</div>
        ${st.schema.sections.map(sec => {
          const defs = customDefs().filter(f => f.section === sec);
          return defs.length ? `<div class="card"><h3>${esc(st.schema.sections.length === 1 && sec === 'Details' ? 'Custom fields' : sec)}</h3>
            ${defs.map(f => group(f, 'cx-' + f.key, e ? e.custom[f.key] : null)).join('')}</div>` : '';
        }).join('')}
        <p class="panel-error" id="formErr" role="alert"></p>
        <div class="panel-actions"><button type="submit" class="btn btn-success" style="flex:1">${e ? 'Save changes' : 'Add employee'}</button>
          <button type="button" class="btn btn-outline" id="formCancel">Cancel</button></div>
      </form>`;
    $('#panelClose', panel).onclick = closePanel;
    $('#formCancel', panel).onclick = () => { if (e) { st.mode = 'view'; drawPanel(); } else closePanel(); };
    const first = panel.querySelector('input,select,textarea'); if (first) first.focus();
    $('#empForm', panel).onsubmit = async (ev) => {
      ev.preventDefault();
      if (st.saving) return;
      const body = {}; const custom = {};
      core.forEach((d, i) => { const v = read(d, 'cf' + i); if (!e || v !== (e[d.key] ?? (d.type === 'yesno' ? false : null))) body[d.key] = v; });
      customDefs().forEach(f => { const v = read(f, 'cx-' + f.key); if (!e || v !== (e.custom[f.key] ?? (f.type === 'yesno' ? false : null))) { if (e || v !== null) custom[f.key] = v; } });
      if (Object.keys(custom).length) body.custom = custom;
      if (e && !Object.keys(body).length) { st.mode = 'view'; return drawPanel(); }
      st.saving = true;
      try {
        const saved = e ? await api('PATCH', `/api/employees/${e.id}`, body) : await api('POST', '/api/employees', body);
        await load();
        st.open = saved.id; st.mode = 'view';
        render();
        toast(e ? `Saved ${saved.name}` : `Added ${saved.name}`, 'success');
      } catch (err) { $('#formErr', panel).textContent = err.message; }
      finally { st.saving = false; }
    };
  }

  // ---------------- bulk ----------------

  function bulkMenu(key, opener) {
    document.querySelector('.bulk-menu')?.remove();
    const items = key === 'site_id' ? st.sites.filter(s => s.active).map(s => [s.id, s.name]) : st.statuses.map(s => [s.value, s.label]);
    const menu = document.createElement('div');
    menu.className = 'bulk-menu'; menu.setAttribute('role', 'menu');
    menu.setAttribute('aria-label', key === 'site_id' ? 'Move to site' : 'Set status');
    menu.innerHTML = items.map(([v, l]) => `<button type="button" role="menuitem" data-v="${esc(v)}">${esc(l)}</button>`).join('');
    document.body.append(menu);
    const close = () => { menu.remove(); document.removeEventListener('mousedown', outside); };
    const outside = (ev) => { if (!menu.contains(ev.target) && ev.target !== opener) close(); };
    document.addEventListener('mousedown', outside);
    menu.onkeydown = (ev) => { if (ev.key === 'Escape') { ev.stopPropagation(); close(); opener.focus(); } };
    menu.querySelectorAll('button').forEach(b => b.onclick = () => {
      close();
      const value = key === 'site_id' ? Number(b.dataset.v) : b.dataset.v;
      runBulk(key, value, b.textContent);
    });
    menu.querySelector('button')?.focus();
  }

  async function runBulk(key, value, label) {
    const ids = [...st.selected];
    const n = ids.length;
    try {
      const r = await api('POST', '/api/employees/bulk', { ids, set: { [key]: value } });
      const msg = key === 'site_id' ? `Moved ${n} employee${n === 1 ? '' : 's'} to ${label}` : `Set ${n} employee${n === 1 ? '' : 's'} to ${label}`;
      st.undo = { token: r.undo_token, expires: Date.parse(r.undo_expires_at) }; // the selection stays, for a second action
      await load(); render();
      toast(msg, 'success', true);
    } catch (e) { toast(e.message, 'error'); }
  }

  async function runUndo() {
    const u = st.undo;
    if (!u || u.expires <= Date.now()) { st.undo = null; return toast('This change can no longer be undone.', 'warning'); }
    st.undo = null;
    try {
      const r = await api('POST', '/api/employees/bulk/undo', { token: u.token });
      await load(); render();
      toast(`Undone: ${r.restored} employee${r.restored === 1 ? '' : 's'} put back` + (r.skipped.length ? `, ${r.skipped.length} left as they were (changed since)` : ''), 'success');
    } catch (e) { toast(e.message, 'error'); }
  }

  // ---------------- keys (one listener, active on this screen only) ----------------

  document.addEventListener('keydown', (ev) => {
    if (location.hash !== '#/employees' || !st.el || !st.el.isConnected) return;
    const typing = ev.target.closest && ev.target.closest('input,select,textarea,[contenteditable]');
    if (ev.key === 'Escape') {
      if (document.querySelector('.bulk-menu')) return;
      if (st.columnsOpen) { st.columnsOpen = false; render(); $('#colBtn', st.el).focus(); return; }
      if (st.open !== null) { ev.preventDefault(); closePanel(); }
      return;
    }
    if ((ev.ctrlKey || ev.metaKey) && !ev.shiftKey && ev.key.toLowerCase() === 'z' && !typing && st.undo) { ev.preventDefault(); runUndo(); return; }
    if ((ev.key === 'ArrowDown' || ev.key === 'ArrowUp') && st.open !== null && st.open !== 'new' && st.mode === 'view' && !typing) {
      const list = filtered().slice(0, st.limit);
      const i = list.findIndex(e => e.id === st.open);
      const next = list[i + (ev.key === 'ArrowDown' ? 1 : -1)];
      if (!next) return;
      ev.preventDefault();
      st.open = next.id; st.opener = String(next.id);
      render();
      const row = st.el.querySelector(`[data-openid="${next.id}"]`); if (row) { row.focus(); row.scrollIntoView({ block: 'nearest' }); }
    }
  });

  // The header search sends its text here.
  $('#globalSearch').addEventListener('keydown', (ev) => {
    if (ev.key !== 'Enter') return;
    st.q = ev.target.value.trim(); st.status = 'all'; st.filters = {}; st.viewId = null; st.open = null; st.selected.clear();
    ev.target.value = '';
    if (location.hash === '#/employees') render(); else location.hash = '#/employees';
  });

  window.Screens = window.Screens || {};
  window.Screens.employees = {
    async show(el) {
      st.el = el;
      if (!st.loaded) el.innerHTML = '<p class="s">Loading employees…</p>';
      try { await load(); } catch (e) {
        el.innerHTML = `<div class="error-message show" role="alert">${esc(e.message)}</div>`; return;
      }
      if (st.el === el) render();
    },
    undo: runUndo,
  };

  // toast(msg, kind, withUndo): one toast at a time, role=status so screen readers hear it.
  function toast(msg, kind = 'success', withUndo = false) {
    let t = document.getElementById('toast');
    if (!t) { t = document.createElement('div'); t.id = 'toast'; t.setAttribute('role', 'status'); document.body.append(t); }
    clearTimeout(t._hide);
    t.className = `toast ${kind} active${withUndo ? ' ux-toast' : ''}`;
    t.innerHTML = `<span aria-hidden="true">${kind === 'error' ? '⚠️' : '✅'}</span> ${esc(msg)}` +
      (withUndo ? ` <button type="button" class="undo">Undo</button> <span class="s">(Ctrl + Z)</span>` : '');
    const u = t.querySelector('.undo'); if (u) u.onclick = (ev) => { ev.stopPropagation(); t.classList.remove('active'); runUndo(); };
    t.onclick = () => t.classList.remove('active');
    t._hide = setTimeout(() => t.classList.remove('active'), withUndo ? 12000 : 5000);
  }
})();
