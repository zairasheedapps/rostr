'use strict';
// Settings (4d): custom fields (add, edit, reorder, archive, restore, date reminders), statuses, sites and lists,
// calendar and holidays, users, backups, workspace (lock, export, delete) and your own password.
// Managers see every section; supervisors and viewers only "Your password" (the server refuses the rest anyway).
// Anything that cannot be undone asks first in an in-page dialog; archives can be undone from the toast.

(() => {
  const SECTIONS = [
    ['fields', '🧩', 'Custom fields'], ['statuses', '🔘', 'Statuses'], ['lists', '📁', 'Sites and lists'],
    ['calendar', '📅', 'Calendar and holidays'], ['users', '👤', 'Users'], ['backups', '💾', 'Backups'], ['updates', '🔄', 'Updates'],
    ['workspace', '🏢', 'Workspace'], ['account', '🔑', 'Your password'],
  ];
  const TYPES = [['text', '🔤', 'Text'], ['number', '🔢', 'Number'], ['date', '📅', 'Date'], ['select', '📃', 'List'],
    ['yesno', '☑️', 'Yes/No'], ['phone', '📞', 'Phone'], ['email', '✉️', 'Email'], ['longtext', '📝', 'Long text']];
  const typeName = (t) => (TYPES.find(x => x[0] === t) || [t, '', cap(t)])[2];
  const LISTS = [['positions', 'Positions'], ['shifts', 'Shifts'], ['vendors', 'Vendors'], ['leave_types', 'Leave types']];
  const GROUPS = { working: 'Working', inactive: 'Not working', offboarded: 'Left' };
  const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  const st = { el: null, sec: 'fields', d: {} };

  const sections = () => (isManager() ? SECTIONS : SECTIONS.filter(s => s[0] === 'account'));
  const badge = (text, cls) => `<span class="ss-badge ${cls}">${esc(text)}</span>`;
  const iconBtn = (label, icon, attrs, cls = 'ss-btn-ghost') => `<button type="button" class="ss-btn ${cls} ss-btn-sm" aria-label="${esc(label)}" title="${esc(label)}" ${attrs}>${icon}</button>`;
  const fail = (e) => toast(e.message, 'error');

  // ---------------- shell ----------------

  function render(body) {
    const el = st.el;
    if (!el || !el.isConnected) return;
    el.innerHTML = `<div class="page-head"><div><h2><span aria-hidden="true">⚙️</span> Settings</h2><p>${esc(me.company_name || '')} · company, people and the fields that matter on site.</p></div></div>
      <div id="ss-wrap"><nav id="ss-nav" aria-label="Settings sections">${sections().map(([k, i, l]) =>
        `<a class="ss-nav-btn${k === st.sec ? ' on' : ''}" href="#/settings/${k}"${k === st.sec ? ' aria-current="page"' : ''}><span aria-hidden="true">${i}</span>${l}</a>`).join('')}</nav>
      <div id="ss-body">${body}</div></div>`;
  }

  async function show(sec) {
    const ok = sections().some(s => s[0] === sec);
    st.sec = ok ? sec : sections()[0][0];
    if (!st.el.querySelector('#ss-body')) render('<p class="s">Loading…</p>');
    try { await LOAD[st.sec](); } catch (e) { render(`<div class="error-message show" role="alert">${esc(e.message)}</div>`); return; }
    draw();
  }
  const draw = () => { render(DRAW[st.sec]()); BIND[st.sec](); };
  const reload = async () => { try { await LOAD[st.sec](); draw(); } catch (e) { fail(e); } };
  const on = (sel, fn) => st.el.querySelectorAll(sel).forEach(b => { b.onclick = () => fn(b.dataset, b); });

  // ---------------- custom fields ----------------

  const LOAD = {};
  const DRAW = {};
  const BIND = {};

  LOAD.fields = async () => { st.d.fields = await api('GET', '/api/fields/employee?includeArchived=1'); };
  DRAW.fields = () => {
    const live = st.d.fields.filter(f => !f.archived_at), old = st.d.fields.filter(f => f.archived_at);
    const row = (f, i) => `<div class="ss-row" data-row="${f.id}"><div class="grow">
        <div class="ss-line"><span class="ss-name">${esc(f.label)}</span>${badge(typeName(f.type), 'b-type')}${f.required ? badge('Required', 'b-req') : ''}${f.show_list ? badge('In list', 'b-list') : ''}
        ${f.remind_days ? badge(`Reminds ${plural(f.remind_days, 'day')} before`, 'b-remind') : ''}</div>
        ${f.type === 'select' && f.options ? `<div class="s">${esc(f.options.join(' · '))}</div>` : ''}</div>
        <div class="ss-acts">${iconBtn(`Move ${f.label} up`, '↑', `data-up="${f.id}"${i === 0 ? ' disabled' : ''}`)}${iconBtn(`Move ${f.label} down`, '↓', `data-down="${f.id}"${i === live.length - 1 ? ' disabled' : ''}`)}
        ${iconBtn(`Edit ${f.label}`, '✏️', `data-edit="${f.id}"`)}${iconBtn(`Archive ${f.label}`, '🗄️', `data-archive="${f.id}"`, 'ss-btn-danger')}</div></div>`;
    return `<div class="ss-head"><div class="ss-section-title"><span aria-hidden="true">🧩</span> Custom fields</div><button type="button" class="ss-btn ss-btn-primary" id="addField">+ Add field</button></div>
      <p class="ss-section-sub">${plural(live.length, 'field')}. Used on employee profiles, in the employees list and in import mapping. A date field can remind you before the date comes.</p>
      ${live.map(row).join('') || '<p class="s">No custom fields yet.</p>'}
      ${old.length ? `<div class="ss-divider"></div><div class="ux-label" style="margin-bottom:8px">Archived fields</div>${old.map(f => `<div class="ss-row inactive"><div class="grow"><div class="ss-line"><span class="ss-name">${esc(f.label)}</span>${badge(typeName(f.type), 'b-type')}</div>
        <div class="s">Hidden everywhere; the values are kept.</div></div><button type="button" class="ss-btn ss-btn-ghost ss-btn-sm" data-restore="${f.id}">Restore ${esc(f.label)}</button></div>`).join('')}` : ''}`;
  };
  BIND.fields = () => {
    $('#addField', st.el).onclick = () => editField(null);
    on('[data-edit]', d => editField(st.d.fields.find(f => f.id === Number(d.edit))));
    const move = async (id, by) => {
      const ids = st.d.fields.filter(f => !f.archived_at).map(f => f.id);
      const i = ids.indexOf(id), j = i + by;
      if (j < 0 || j >= ids.length) return;
      [ids[i], ids[j]] = [ids[j], ids[i]];
      try { st.d.fields = await api('POST', '/api/fields/employee/reorder', { ids }); draw(); } catch (e) { return fail(e); }
      const b = st.el.querySelector(`[data-${by < 0 ? 'up' : 'down'}="${id}"]:not([disabled])`) || st.el.querySelector(`[data-edit="${id}"]`);
      if (b) b.focus();
    };
    on('[data-up]', d => move(Number(d.up), -1));
    on('[data-down]', d => move(Number(d.down), 1));
    on('[data-archive]', async (d) => {
      const f = st.d.fields.find(x => x.id === Number(d.archive));
      try { await api('POST', `/api/fields/employee/${f.id}/archive`); } catch (e) { return fail(e); }
      await reload();
      toast(`${f.label} archived`, 'success', async () => {
        try { await api('POST', `/api/fields/employee/${f.id}/restore`); toast(`${f.label} is back`); await reload(); } catch (e) { fail(e); }
      });
    });
    on('[data-restore]', async (d) => {
      try { await api('POST', `/api/fields/employee/${d.restore}/restore`); toast('Field restored'); await reload(); } catch (e) { fail(e); }
    });
  };

  function editField(f) {
    const type0 = f ? f.type : 'text';
    const d = openDialog({
      title: f ? `Edit field: ${f.label}` : 'Add a field', width: 600,
      body: `<div class="error-message" id="fErr" role="alert"></div>
        <div class="form-group"><label for="fLabel">Name</label><input type="text" id="fLabel" maxlength="100" value="${esc(f ? f.label : '')}"><small>Shown as the column title and on the employee profile.</small></div>
        <fieldset class="form-group plain"><legend>Type</legend><div class="type-cards">${TYPES.map(([t, i, l]) =>
          `<label class="type-card"><input type="radio" name="fType" value="${t}"${t === type0 ? ' checked' : ''}><span aria-hidden="true">${i}</span>${l}</label>`).join('')}</div>
          ${f ? '<small>Changing the type keeps the values only when every one of them fits the new type.</small>' : ''}</fieldset>
        <div class="form-group" id="fOptsBox"><label for="fOpts">Choices, one per line</label><textarea id="fOpts" rows="4">${esc(f && f.options ? f.options.join('\n') : '')}</textarea></div>
        <div class="form-group" id="fReplaceBox" hidden><label for="fReplace">Employees who have a removed choice get</label><select id="fReplace"></select></div>
        <div class="ss-checks">
          <label class="toggle-label"><input type="checkbox" id="fReq"${f && f.required ? ' checked' : ''}> Required when adding an employee</label>
          <label class="toggle-label"><input type="checkbox" id="fList"${!f || f.show_list ? ' checked' : ''}> Show in the employees list</label>
          <label class="toggle-label"><input type="checkbox" id="fFilter"${f && f.show_filter ? ' checked' : ''}> Use as a filter and in search</label>
          <div class="remind-row" id="fRemindBox"><label class="toggle-label"><input type="checkbox" id="fRemindOn"${f && f.remind_days ? ' checked' : ''}> Remind me</label>
            <input type="number" id="fRemind" min="1" max="365" value="${f && f.remind_days ? f.remind_days : 30}" aria-label="Days before the date"><span>days before, under Needs attention on the dashboard</span></div>
        </div>`,
      footer: `<button type="button" class="btn btn-ghost" data-close>Cancel</button><button type="button" class="btn btn-success" id="fSave">💾 Save field</button>`,
    });
    const el = d.el;
    el.querySelectorAll('[data-close]').forEach(b => b.onclick = d.close);
    const type = () => el.querySelector('input[name=fType]:checked').value;
    const sync = () => {
      el.querySelector('#fOptsBox').hidden = type() !== 'select';
      el.querySelector('#fRemindBox').hidden = type() !== 'date';
      el.querySelector('#fRemind').disabled = !el.querySelector('#fRemindOn').checked;
    };
    el.querySelectorAll('input[name=fType], #fRemindOn').forEach(i => i.onchange = sync);
    sync();
    const err = (m) => { const b = el.querySelector('#fErr'); b.textContent = m; b.classList.add('show'); };
    let replace; // set after the server says a removed choice is in use
    el.querySelector('#fSave').onclick = () => busySave(el.querySelector('#fSave'), async () => {
      const body = { label: el.querySelector('#fLabel').value.trim(), type: type(),
        required: el.querySelector('#fReq').checked, show_list: el.querySelector('#fList').checked, show_filter: el.querySelector('#fFilter').checked };
      if (!body.label) return err('Give the field a name.');
      if (body.type === 'select') {
        body.options = [...new Set(el.querySelector('#fOpts').value.split('\n').map(s => s.trim()).filter(Boolean))];
        if (!body.options.length) return err('Add at least one choice.');
      }
      if (body.type === 'date') {
        const n = Number(el.querySelector('#fRemind').value);
        if (el.querySelector('#fRemindOn').checked && !(Number.isInteger(n) && n >= 1 && n <= 365)) return err('Remind me: a whole number of days from 1 to 365.');
        body.remind_days = el.querySelector('#fRemindOn').checked ? n : null;
      }
      if (replace !== undefined) body.replaceWith = el.querySelector('#fReplace').value || null;
      try {
        if (f) await api('PATCH', `/api/fields/employee/${f.id}`, body); else await api('POST', '/api/fields/employee', body);
      } catch (e) {
        if (e.code === 'option_in_use') {
          replace = true;
          const s = el.querySelector('#fReplace');
          s.innerHTML = `<option value="">Nothing (leave it empty)</option>${body.options.map(o => `<option>${esc(o)}</option>`).join('')}`;
          el.querySelector('#fReplaceBox').hidden = false;
          return err(`${plural(e.data.count, 'employee')} ${e.data.count === 1 ? 'has' : 'have'} a choice you removed. Pick what they get instead, then save again.`);
        }
        if (e.code === 'type_change_blocked') return err(`${plural(e.data.count, 'employee')} ${e.data.count === 1 ? 'has a value' : 'have values'} that do not fit ${typeName(body.type)}. Fix those first, or keep the type.`);
        return err(e.message);
      }
      d.close();
      toast(f ? `${body.label} saved` : `${body.label} added`);
      await reload();
    });
  }

  async function busySave(btn, fn) { btn.disabled = true; try { await fn(); } finally { if (btn.isConnected) btn.disabled = false; } }

  // ---------------- statuses ----------------

  LOAD.statuses = async () => { st.d.statuses = await api('GET', '/api/statuses?includeArchived=1'); };
  DRAW.statuses = () => `<div class="ss-head"><div class="ss-section-title"><span aria-hidden="true">🔘</span> Statuses</div><button type="button" class="ss-btn ss-btn-primary" id="addStatus">+ Add status</button></div>
    <p class="ss-section-sub">Each status belongs to a group: Working counts toward seats and the daily log, Left opens a seat.</p>
    ${st.d.statuses.map(s => `<div class="ss-row${s.archived_at ? ' inactive' : ''}"><div class="grow"><div class="ss-line">${s.color ? `<span class="dot" style="background:${esc(s.color)}" aria-hidden="true"></span>` : ''}<span class="ss-name">${esc(s.label)}</span>${badge(GROUPS[s.group] || s.group, 'b-type')}${s.archived_at ? badge('Archived', 'b-off') : ''}</div></div>
      <div class="ss-acts">${iconBtn(`Edit ${s.label}`, '✏️', `data-edit="${s.id}"`)}${s.archived_at ? `<button type="button" class="ss-btn ss-btn-ghost ss-btn-sm" data-restore="${s.id}">Restore ${esc(s.label)}</button>` : iconBtn(`Archive ${s.label}`, '🗄️', `data-archive="${s.id}"`, 'ss-btn-danger')}</div></div>`).join('')}`;
  BIND.statuses = () => {
    $('#addStatus', st.el).onclick = () => editStatus(null);
    on('[data-edit]', d => editStatus(st.d.statuses.find(s => s.id === Number(d.edit))));
    on('[data-archive]', d => setArchived(`/api/statuses/${d.archive}`, true, st.d.statuses.find(s => s.id === Number(d.archive)).label));
    on('[data-restore]', d => setArchived(`/api/statuses/${d.restore}`, false, st.d.statuses.find(s => s.id === Number(d.restore)).label));
  };
  function editStatus(s) {
    formDialog(s ? `Edit status: ${s.label}` : 'Add a status', `
      <div class="form-group"><label for="sLabel">Name</label><input type="text" id="sLabel" maxlength="100" value="${esc(s ? s.label : '')}"></div>
      <div class="form-group"><label for="sGroup">Group</label><select id="sGroup">${Object.entries(GROUPS).map(([k, l]) => `<option value="${k}"${s && s.group === k ? ' selected' : ''}>${l}</option>`).join('')}</select></div>
      <div class="form-group"><label for="sColor">Colour</label><input type="color" id="sColor" value="${esc(s && s.color ? s.color : '#4E2A84')}"></div>`,
    async (el) => {
      const body = { label: el.querySelector('#sLabel').value.trim(), group: el.querySelector('#sGroup').value, color: el.querySelector('#sColor').value };
      if (s) await api('PATCH', `/api/statuses/${s.id}`, body); else await api('POST', '/api/statuses', body);
      toast(`${body.label} saved`);
    });
  }

  // Archive or restore anything with /archive and /restore routes; archiving offers Undo.
  async function setArchived(base, archive, label) {
    try { await api('POST', `${base}/${archive ? 'archive' : 'restore'}`); } catch (e) { return fail(e); }
    await reload();
    if (!archive) return toast(`${label} restored`);
    toast(`${label} archived`, 'success', async () => { try { await api('POST', `${base}/restore`); toast(`${label} is back`); await reload(); } catch (e) { fail(e); } });
  }

  // A small form in a dialog; save(el) throws to show the error in place.
  function formDialog(title, body, save, okLabel = 'Save') {
    const d = openDialog({ title, body: `<div class="error-message" id="dErr" role="alert"></div>${body}`,
      footer: `<button type="button" class="btn btn-ghost" data-close>Cancel</button><button type="button" class="btn btn-success" id="dOk">${esc(okLabel)}</button>` });
    d.el.querySelectorAll('[data-close]').forEach(b => b.onclick = d.close);
    const go = () => busySave(d.el.querySelector('#dOk'), async () => {
      try { await save(d.el); } catch (e) { const b = d.el.querySelector('#dErr'); b.textContent = e.message; b.classList.add('show'); return; }
      d.close(); await reload();
    });
    d.el.querySelector('#dOk').onclick = go;
    d.el.querySelectorAll('input:not([type=checkbox]):not([type=color])').forEach(i => i.onkeydown = (ev) => { if (ev.key === 'Enter') { ev.preventDefault(); go(); } });
  }

  // ---------------- sites and lists ----------------

  LOAD.lists = async () => {
    const [sites, ...vals] = await Promise.all([api('GET', '/api/sites?size=500&sort=name'), ...LISTS.map(([k]) => api('GET', `/api/lists/${k}?includeArchived=1`))]);
    st.d.sites = sites.items; st.d.lists = Object.fromEntries(LISTS.map(([k], i) => [k, vals[i]]));
  };
  DRAW.lists = () => {
    const sites = st.d.sites.filter(s => !s.deleted_at);
    const card = (key, title, items) => `<section class="ss-card" aria-labelledby="h-${key}"><div class="ss-head"><h3 id="h-${key}">${esc(title)}</h3>
        <form class="ss-add" data-add="${key}"><input type="text" maxlength="100" aria-label="New ${esc(title.toLowerCase().replace(/s$/, ''))}" placeholder="Add…"><button type="submit" class="ss-btn ss-btn-primary">Add</button></form></div>
      ${items.map(i => `<div class="ss-row${i.off ? ' inactive' : ''}"><span class="grow ss-name">${esc(i.label)}${i.off ? ` ${badge(i.offLabel, 'b-off')}` : ''}</span>
        <span class="ss-acts">${iconBtn(`Rename ${i.label}`, '✏️', `data-rename="${key}:${i.id}"`)}${i.off ? `<button type="button" class="ss-btn ss-btn-ghost ss-btn-sm" data-on="${key}:${i.id}">${key === 'sites' ? 'Reopen' : 'Restore'} ${esc(i.label)}</button>`
          : iconBtn(`${key === 'sites' ? 'Close' : 'Archive'} ${i.label}`, '🗄️', `data-off="${key}:${i.id}"`, 'ss-btn-danger')}</span></div>`).join('') || '<p class="s">None yet.</p>'}</section>`;
    return `<div class="ss-section-title"><span aria-hidden="true">📁</span> Sites and lists</div>
      <p class="ss-section-sub">The choices people pick from. Renaming changes every employee who has it; archived choices stay on old records.</p>
      <div class="ss-cards">${card('sites', 'Sites', sites.map(s => ({ id: s.id, label: s.name, off: !s.active, offLabel: 'Closed' })))}
      ${LISTS.map(([k, t]) => card(k, t, st.d.lists[k].map(v => ({ id: v.id, label: v.value, off: !!v.archived_at, offLabel: 'Archived' })))).join('')}</div>`;
  };
  BIND.lists = () => {
    st.el.querySelectorAll('[data-add]').forEach(f => f.onsubmit = async (ev) => {
      ev.preventDefault();
      const key = f.dataset.add, v = f.querySelector('input').value.trim();
      if (!v) return;
      try { await (key === 'sites' ? api('POST', '/api/sites', { name: v }) : api('POST', `/api/lists/${key}`, { value: v })); } catch (e) { return fail(e); }
      toast(`${v} added`); await reload();
      const again = st.el.querySelector(`[data-add="${key}"] input`); if (again) again.focus();
    });
    const split = (s) => { const [k, id] = s.split(':'); return [k, Number(id)]; };
    const label = (k, id) => (k === 'sites' ? st.d.sites.find(s => s.id === id).name : st.d.lists[k].find(v => v.id === id).value);
    on('[data-rename]', (d) => {
      const [k, id] = split(d.rename);
      formDialog(`Rename ${label(k, id)}`, `<div class="form-group"><label for="rnName">New name</label><input type="text" id="rnName" maxlength="100" value="${esc(label(k, id))}"></div>`, async (el) => {
        const v = el.querySelector('#rnName').value.trim();
        await (k === 'sites' ? api('PATCH', `/api/sites/${id}`, { name: v }) : api('PATCH', `/api/lists/${k}/${id}`, { value: v }));
        toast(`Renamed to ${v}`);
      });
    });
    const toggle = async (s, off) => {
      const [k, id] = split(s);
      if (k !== 'sites') return setArchived(`/api/lists/${k}/${id}`, off, label(k, id));
      try { await api('PATCH', `/api/sites/${id}`, { active: !off }); } catch (e) { return fail(e); }
      await reload(); toast(`${label(k, id)} ${off ? 'closed' : 'reopened'}`);
    };
    on('[data-off]', d => toggle(d.off, true));
    on('[data-on]', d => toggle(d.on, false));
  };

  // ---------------- calendar and holidays ----------------

  LOAD.calendar = async () => {
    st.d.year = st.d.year || Number(todayIso().slice(0, 4));
    const [cal, hol] = await Promise.all([api('GET', '/api/settings/calendar'), api('GET', `/api/holidays?year=${st.d.year}`)]);
    st.d.cal = cal; st.d.holidays = hol;
  };
  DRAW.calendar = () => `<div class="ss-section-title"><span aria-hidden="true">📅</span> Calendar and holidays</div>
    <p class="ss-section-sub">Days off are skipped by the daily log and do not count as absent.</p>
    <fieldset class="form-group plain"><legend>Weekly days off</legend><div class="chips">${DAYS.map((n, i) => `<button type="button" class="chip${st.d.cal.weekly_off_days.includes(i) ? ' on' : ''}" data-day="${i}" aria-pressed="${st.d.cal.weekly_off_days.includes(i)}">${n.slice(0, 3)}<span class="sr-only">${n.slice(3)}</span></button>`).join('')}</div></fieldset>
    <button type="button" class="ss-btn ss-btn-primary" id="saveDays">Save days off</button>
    <div class="ss-divider"></div>
    <div class="ss-head"><h3>Holidays in ${st.d.year}</h3><span class="ss-acts">${iconBtn(`Holidays in ${st.d.year - 1}`, '‹', 'data-year="-1"')}${iconBtn(`Holidays in ${st.d.year + 1}`, '›', 'data-year="1"')}</span></div>
    <form class="ss-add wide" id="addHoliday"><input type="date" id="hDate" aria-label="Holiday date"><input type="text" id="hName" maxlength="100" aria-label="Holiday name" placeholder="Name, e.g. New Year"><button type="submit" class="ss-btn ss-btn-primary">Add holiday</button></form>
    ${st.d.holidays.map(h => `<div class="ss-row"><span class="grow"><span class="ss-name">${esc(h.name)}</span> <span class="s">${esc(fmtDate(h.date, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' }))}</span></span>
      ${iconBtn(`Remove ${h.name}`, '🗑', `data-del="${h.id}"`, 'ss-btn-danger')}</div>`).join('') || `<p class="s">No holidays in ${st.d.year}.</p>`}`;
  BIND.calendar = () => {
    st.el.querySelectorAll('.chip').forEach(c => c.onclick = () => c.setAttribute('aria-pressed', c.classList.toggle('on')));
    $('#saveDays', st.el).onclick = async () => {
      const weekly_off_days = [...st.el.querySelectorAll('.chip.on')].map(c => Number(c.dataset.day));
      try { await api('PUT', '/api/settings/calendar', { weekly_off_days }); toast('Days off saved'); await reload(); } catch (e) { fail(e); }
    };
    on('[data-year]', async (d) => { st.d.year += Number(d.year); await reload(); });
    $('#addHoliday', st.el).onsubmit = async (ev) => {
      ev.preventDefault();
      const date = $('#hDate', st.el).value, name = $('#hName', st.el).value.trim();
      if (!date || !name) return toast('Pick a date and type a name.', 'error');
      try { await api('POST', '/api/holidays', { date, name }); } catch (e) { return fail(e); }
      toast(`${name} added`); st.d.year = Number(date.slice(0, 4)); await reload();
    };
    on('[data-del]', async (d) => {
      const h = st.d.holidays.find(x => x.id === Number(d.del));
      if (!await confirmBox({ title: `Remove ${h.name}?`, text: `${fmtDate(h.date)} becomes a normal working day again.`, ok: 'Remove holiday', danger: true })) return;
      try { await api('DELETE', `/api/holidays/${h.id}`); toast(`${h.name} removed`); await reload(); } catch (e) { fail(e); }
    });
  };

  // ---------------- users ----------------

  LOAD.users = async () => { st.d.users = await api('GET', '/api/users'); };
  DRAW.users = () => `<div class="ss-head"><div class="ss-section-title"><span aria-hidden="true">👤</span> Users</div><button type="button" class="ss-btn ss-btn-primary" id="addUser">+ Add user</button></div>
    <p class="ss-section-sub">Managers change everything. Supervisors mark the daily log, leave and employees. Viewers only look.</p>
    ${st.d.users.map(u => `<div class="ss-row${u.active ? '' : ' inactive'}"><span class="ava" aria-hidden="true">${esc(initials(u.full_name))}</span>
      <div class="grow"><div class="ss-line"><span class="ss-name">${esc(u.full_name)}</span>${badge(cap(u.role), 'b-type')}${u.active ? '' : badge('Turned off', 'b-off')}${u.id === me.user.id ? badge('You', 'b-list') : ''}</div><div class="s">${esc(u.username)}${u.last_login_at ? ` · last signed in ${esc(fmtDate(u.last_login_at))}` : ''}</div></div>
      <div class="ss-acts">${iconBtn(`Edit ${u.full_name}`, '✏️', `data-edit="${u.id}"`)}${iconBtn(`New password for ${u.full_name}`, '🔑', `data-pass="${u.id}"`)}</div></div>`).join('')}`;
  BIND.users = () => {
    $('#addUser', st.el).onclick = () => formDialog('Add a user', `
      <div class="form-group"><label for="uName">Name</label><input type="text" id="uName" maxlength="100" autocomplete="off"></div>
      <div class="form-group"><label for="uUser">Username</label><input type="text" id="uUser" maxlength="40" autocomplete="off" autocapitalize="none" spellcheck="false"><small>3 to 40 characters: letters, digits, dot, dash or underscore.</small></div>
      <div class="form-group"><label for="uRole">Role</label><select id="uRole"><option value="supervisor">Supervisor</option><option value="viewer">Viewer</option><option value="manager">Manager</option></select></div>
      <div class="form-group"><label for="uPass">Password</label><input type="password" id="uPass" maxlength="128" autocomplete="new-password"><small>At least 8 characters. Give it to them in person.</small></div>`,
    async (el) => {
      const b = { full_name: el.querySelector('#uName').value.trim(), username: el.querySelector('#uUser').value.trim().toLowerCase(), role: el.querySelector('#uRole').value, password: el.querySelector('#uPass').value };
      await api('POST', '/api/users', b); toast(`${b.full_name} can sign in now`);
    }, 'Add user');
    on('[data-edit]', (d) => {
      const u = st.d.users.find(x => x.id === Number(d.edit));
      formDialog(`Edit ${u.full_name}`, `
        <div class="form-group"><label for="uName">Name</label><input type="text" id="uName" maxlength="100" value="${esc(u.full_name)}"></div>
        <div class="form-group"><label for="uRole">Role</label><select id="uRole">${['manager', 'supervisor', 'viewer'].map(r => `<option value="${r}"${u.role === r ? ' selected' : ''}>${cap(r)}</option>`).join('')}</select></div>
        <label class="toggle-label"><input type="checkbox" id="uActive"${u.active ? ' checked' : ''}> Can sign in</label>`,
      async (el) => {
        const b = { full_name: el.querySelector('#uName').value.trim(), role: el.querySelector('#uRole').value, active: el.querySelector('#uActive').checked };
        if (u.active && !b.active && !await confirmBox({ title: `Turn off ${u.full_name}?`, text: `${u.full_name} is signed out everywhere and cannot sign in until you turn them back on.`, ok: 'Turn off', danger: true })) throw new Error('Nothing changed.');
        await api('PATCH', `/api/users/${u.id}`, b); toast(`${b.full_name} saved`);
      });
    });
    on('[data-pass]', (d) => {
      const u = st.d.users.find(x => x.id === Number(d.pass));
      formDialog(`New password for ${u.full_name}`, `<div class="form-group"><label for="uPass">New password</label><input type="password" id="uPass" maxlength="128" autocomplete="new-password"><small>At least 8 characters. Their other sessions end.</small></div>`,
        async (el) => { await api('POST', `/api/users/${u.id}/password`, { new_password: el.querySelector('#uPass').value }); toast('Password changed'); }, 'Set password');
    });
  };

  // ---------------- backups ----------------

  LOAD.backups = async () => { st.d.backups = await api('GET', '/api/backups'); };
  const KIND = { automatic: 'Automatic', manual: 'Made by hand', 'pre-restore': 'Before a restore', 'pre-update': 'Before an update' };
  DRAW.backups = () => `<div class="ss-head"><div class="ss-section-title"><span aria-hidden="true">💾</span> Backups</div><button type="button" class="ss-btn ss-btn-primary" id="makeBackup">Make a backup now</button></div>
    <p class="ss-section-sub">Rostr keeps a backup every day on this PC. Download one to keep it somewhere else too.</p>
    ${st.d.backups.map(b => `<div class="ss-row"><div class="grow"><div class="ss-line"><span class="ss-name">${esc(new Date(b.created_at).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' }))}</span>${badge(KIND[b.kind] || b.kind, 'b-type')}</div>
      <div class="s">${esc(b.name)} · ${Math.max(1, Math.round(b.size / 1024))} KB</div></div>
      <div class="ss-acts"><a class="ss-btn ss-btn-ghost ss-btn-sm" href="/api/backups/${encodeURIComponent(b.name)}/download" download>Download</a><button type="button" class="ss-btn ss-btn-danger ss-btn-sm" data-restore="${esc(b.name)}">Restore…</button></div></div>`).join('') || '<p class="s">No backups yet.</p>'}`;
  BIND.backups = () => {
    $('#makeBackup', st.el).onclick = async () => { try { await api('POST', '/api/backups'); toast('Backup made'); await reload(); } catch (e) { fail(e); } };
    on('[data-restore]', async (d) => {
      const ok = await confirmBox({ title: 'Restore this backup?', danger: true, ok: 'Restore backup',
        text: `Everything goes back to ${d.restore}. Changes since then are kept in a "before a restore" backup, and you get a new recovery code.` });
      if (!ok) return;
      try {
        const r = await api('POST', `/api/backups/${encodeURIComponent(d.restore)}/restore`);
        if (r.recovery_code) showCode(r.recovery_code, { title: 'Save your new recovery code', sub: 'The backup is restored. Your old code no longer works.', next: boot, nextLabel: 'Open Rostr' });
        else boot();
      } catch (e) { fail(e); }
    });
  };

  // ---------------- updates (drawn by web/js/updates.js) ----------------

  LOAD.updates = async () => { st.d.updates = await api('GET', '/api/updates'); };
  DRAW.updates = () => window.Updates.settingsHtml(st.d.updates);
  BIND.updates = () => window.Updates.bindSettings(st.el);

  // ---------------- workspace ----------------

  LOAD.workspace = async () => { me = await api('GET', '/api/me'); };
  DRAW.workspace = () => `<div class="ss-section-title"><span aria-hidden="true">🏢</span> Workspace</div>
    <p class="ss-section-sub">The company and the data on this PC.</p>
    <div class="ss-row"><div class="grow"><div class="ss-name">Company</div><div class="s">${esc(me.company_name || '')}</div></div></div>
    ${me.mode === 'local' ? `<div class="ss-row"><div class="grow"><div class="ss-name">Ask for a password when Rostr opens</div><div class="s">${me.lock ? 'On: everyone signs in.' : 'Off: anyone at this PC opens Rostr as you.'}</div></div>
      <button type="button" class="ss-btn ${me.lock ? 'ss-btn-danger' : 'ss-btn-primary'}" id="lockToggle">${me.lock ? 'Turn off' : 'Turn on'}</button></div>` : ''}
    <div class="ss-row"><div class="grow"><div class="ss-name">Export everything</div><div class="s">A zip with the database and the employees list in Excel. Keep it safe: it holds your people's data.</div></div>
      <a class="ss-btn ss-btn-ghost" href="/api/workspace/export" download>Download export</a></div>
    ${me.mode === 'local' ? `<div class="ss-divider"></div><div class="ss-row danger-zone"><div class="grow"><div class="ss-name">Delete this workspace</div><div class="s">Rostr starts empty, ready for setup. The old data folder is moved aside next to it, not erased.</div></div>
      <button type="button" class="ss-btn ss-btn-danger" id="deleteWs">Delete workspace…</button></div>` : ''}`;
  BIND.workspace = () => {
    const lock = $('#lockToggle', st.el);
    if (lock) lock.onclick = async () => {
      const turnOn = !me.lock;
      const pw = await confirmBox({ title: turnOn ? 'Ask for a password?' : 'Stop asking for a password?', danger: !turnOn, ok: turnOn ? 'Turn on' : 'Turn off',
        text: turnOn ? 'Everyone signs in when Rostr opens.' : 'Anyone who can use this PC opens Rostr without signing in.', ask: { label: 'Your password', type: 'password' } });
      if (!pw) return;
      try { await api('PUT', '/api/settings/lock', { lock: turnOn, password: pw }); toast(turnOn ? 'Password on' : 'Password off'); await reload(); } catch (e) { fail(e); }
    };
    const del = $('#deleteWs', st.el);
    if (del) del.onclick = async () => {
      const got = await confirmBox({ title: 'Delete this workspace?', danger: true, ok: 'Delete workspace',
        text: `Rostr will be empty and ask for setup again. To be sure, type the company name (${me.company_name}) and your password.`,
        ask: { label: 'Company name' }, ask2: { label: 'Your password', type: 'password' } });
      if (!got) return;
      try { await api('POST', '/api/workspace/delete', { company_name: got[0], password: got[1] }); me = null; boot(); } catch (e) { fail(e); }
    };
  };

  // ---------------- your password ----------------

  LOAD.account = async () => {};
  DRAW.account = () => `<div class="ss-section-title"><span aria-hidden="true">🔑</span> Your password</div>
    <p class="ss-section-sub">Signed in as ${esc(me.user.full_name)} (${esc(me.user.username)}, ${esc(cap(me.user.role))}).${isManager() ? '' : ' A manager changes the other settings.'}</p>
    <form class="login-form ss-narrow" id="pwForm" novalidate>
      <div class="error-message" id="pwErr" role="alert"></div>
      <div class="form-group"><label for="pwOld">Current password</label><input type="password" id="pwOld" autocomplete="current-password"></div>
      <div class="form-group"><label for="pwNew">New password</label><input type="password" id="pwNew" maxlength="128" autocomplete="new-password"><small>At least 8 characters. You stay signed in here; other sessions end.</small></div>
      <button type="submit" class="btn btn-success">Change password</button></form>`;
  BIND.account = () => {
    $('#pwForm', st.el).onsubmit = async (ev) => {
      ev.preventDefault();
      const err = $('#pwErr', st.el);
      try {
        await api('POST', `/api/users/${me.user.id}/password`, { current_password: $('#pwOld', st.el).value, new_password: $('#pwNew', st.el).value });
        toast('Password changed'); $('#pwForm', st.el).reset(); err.classList.remove('show');
      } catch (e) { err.textContent = e.message; err.classList.add('show'); }
    };
  };

  window.Screens = window.Screens || {};
  window.Screens.settings = {
    async show(el) {
      if (st.el !== el || !el.querySelector('#ss-body')) { st.el = el; el.innerHTML = '<p class="s">Loading settings…</p>'; }
      await show(subpath());
    },
  };
})();
