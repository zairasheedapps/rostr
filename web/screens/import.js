'use strict';
// Import (4d): Excel import of employees in three steps. 1 Upload: the file goes to /api/import/employees/preview,
// which suggests a mapping and stores nothing. 2 Match columns: each sheet column -> a Rostr field, a new field, or skip.
// 3 Review: commit runs in one transaction, so either every row is saved or none is, and every row error is listed.

(() => {
  const MAX = 10 * 1024 * 1024;
  const CORE = ['staff_id', 'name', 'status', 'site_id', 'position', 'shift', 'vendor', 'joining_date', 'last_working_date'];
  const TYPE_NAMES = { text: 'text', longtext: 'long text', number: 'number', date: 'date', select: 'list', yesno: 'yes/no', phone: 'phone', email: 'email' };
  const st = { el: null, step: 1, file: null, name: '', preview: null, schema: null, choice: {}, mode: 'create', result: null, errors: null, needs: null, error: null, busy: false };

  const reset = () => Object.assign(st, { step: 1, file: null, name: '', preview: null, choice: {}, mode: 'create', result: null, errors: null, needs: null, error: null });

  // value of a mapping in the <select>: core:key, custom:key, new_field, skip
  const toChoice = (m) => (m.action === 'core' || m.action === 'custom' ? `${m.action}:${m.key}` : m.action === 'new_field' && isManager() ? 'new_field' : 'skip');
  const label = (key) => (st.schema.core.find(d => d.key === key) || {}).label || key;

  function render() {
    const el = st.el;
    if (!el || !el.isConnected) return;
    if (!canWrite()) {
      el.innerHTML = `${head()}<div class="notice" role="note">Importing changes employees, so it is for managers and supervisors. Ask one of them to import the file.</div>`;
      return;
    }
    const steps = [['Upload', 1], ['Match columns', 2], ['Review', 3]];
    el.innerHTML = `${head()}
      <ol class="imp-steps" aria-label="Import steps">${steps.map(([l, n]) => `<li class="${n < st.step ? 'done' : n === st.step ? 'now' : ''}"${n === st.step ? ' aria-current="step"' : ''}>${n < st.step ? '✓' : n} ${l}</li>`).join('')}</ol>
      ${st.error ? `<div class="error-message show" role="alert">${esc(st.error)}</div>` : ''}
      ${st.step === 1 ? upload() : st.step === 2 ? match() : review()}`;
    bind();
  }

  const head = () => `<div class="page-head"><div><h2><span aria-hidden="true">📥</span> Import employees</h2><p>Check the columns before anything is saved. Either every row is saved or none is.</p></div>
    <a class="btn btn-ghost" href="/api/export/employees" download><span aria-hidden="true">📄</span> Download the list as a template</a></div>`;

  const upload = () => `<div class="iepanel imp-drop" id="drop">
      <div class="imp-ico" aria-hidden="true">📊</div>
      <div class="grow"><div class="t">Choose an Excel file (.xlsx)</div><div class="s">Row 1 holds the column names. Up to 10 MB and 5,000 rows. A Staff ID column is needed.</div></div>
      <label class="btn" for="impFile">Choose file</label><input type="file" id="impFile" accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" class="sr-only">
    </div>${st.busy ? '<p class="s" role="status">Reading the file…</p>' : ''}`;

  function match() {
    const p = st.preview;
    const opts = [
      ...CORE.map(k => [`core:${k}`, label(k)]),
      ...st.schema.custom.map(f => [`custom:${f.key}`, `${f.label} (custom)`]),
    ];
    const sample = (h) => p.sample.map(r => r[h]).filter(v => v !== null && v !== undefined && v !== '').slice(0, 2).map(String).join(' · ') || '—';
    const used = Object.values(st.choice).filter(v => v !== 'skip' && v !== 'new_field');
    return `<div class="iepanel imp-file"><div class="imp-ico" aria-hidden="true">📊</div>
        <div class="grow"><div class="t">${esc(st.name)}</div><div class="s">${plural(p.row_count, 'row')} · ${plural(p.headers.length, 'column')}</div></div>
        <span class="badge badge-success">Read</span><button type="button" class="btn btn-small btn-ghost" id="changeFile">Change file</button></div>
      <div class="iepanel"><h3>Match columns</h3>
        <div class="preview-table-wrap"><table class="preview-table imp-map"><thead><tr><th scope="col">Sheet column</th><th scope="col">Rostr field</th><th scope="col">Sample values</th></tr></thead><tbody>
        ${p.headers.map((h, i) => {
          const m = p.mapping[h], c = st.choice[h];
          const dup = c !== 'skip' && c !== 'new_field' && used.filter(v => v === c).length > 1;
          return `<tr class="${c === 'skip' ? 'skip' : ''}"><th scope="row">${esc(h)}</th><td>
            <select data-col="${i}" aria-label="Rostr field for ${esc(h)}"${dup ? ' aria-invalid="true"' : ''}>
              ${opts.map(([v, l]) => `<option value="${esc(v)}"${c === v ? ' selected' : ''}>${esc(l)}</option>`).join('')}
              ${isManager() ? `<option value="new_field"${c === 'new_field' ? ' selected' : ''}>New field: ${esc(h)} (${esc(TYPE_NAMES[m.suggested_type || 'text'] || 'text')})</option>` : ''}
              <option value="skip"${c === 'skip' ? ' selected' : ''}>Skip this column</option></select>
            ${dup ? '<div class="imp-warn">Two columns go to this field.</div>' : ''}</td><td class="s">${esc(sample(h))}</td></tr>`;
        }).join('')}</tbody></table></div></div>
      <fieldset class="iepanel imp-mode"><legend>When a Staff ID is already in Rostr</legend>
        <label class="toggle-label"><input type="radio" name="impMode" value="create"${st.mode === 'create' ? ' checked' : ''}> Count it as a problem: the import only adds new employees</label>
        <label class="toggle-label"><input type="radio" name="impMode" value="upsert"${st.mode === 'upsert' ? ' checked' : ''}> Update that employee with the values in the file (blank cells change nothing)</label></fieldset>
      <div class="imp-bar"><div class="grow"><strong>${plural(p.row_count, 'row')}</strong> to import into ${esc(me.company_name || 'Rostr')}. Rostr checks every row; if one has a problem, nothing is saved and you see the list.</div>
        <button type="button" class="btn btn-outline" id="back">← Back</button><button type="button" class="btn btn-success" id="commit"${st.busy ? ' disabled' : ''}><span aria-hidden="true">📥</span> Import ${plural(p.row_count, 'employee')}</button></div>`;
  }

  function review() {
    if (st.errors) {
      return `<div class="iepanel imp-errors"><h3><span aria-hidden="true">⚠️</span> ${plural(st.errors.length, 'problem')} in the file. Nothing was saved.</h3>
        <p class="s">Fix these rows in Excel, save, then choose the file again. Row numbers are the Excel row numbers.</p>
        <div class="preview-table-wrap"><table class="preview-table"><thead><tr><th scope="col">Row</th><th scope="col">Column</th><th scope="col">Problem</th></tr></thead><tbody>
        ${st.errors.map(e => `<tr><td class="num">${e.row}</td><td>${esc(e.field || '—')}</td><td>${esc(cap(e.message))}</td></tr>`).join('')}</tbody></table></div></div>
        <div class="imp-bar"><div class="grow">Nothing changed in Rostr.</div><button type="button" class="btn btn-outline" id="back">← Back to columns</button><button type="button" class="btn" id="again">Choose another file</button></div>`;
    }
    if (st.needs) {
      const n = st.needs;
      return `<div class="iepanel imp-errors"><h3><span aria-hidden="true">⚠️</span> A manager must add these first. Nothing was saved.</h3><ul class="imp-list">
        ${n.new_fields.map(f => `<li>New field: <b>${esc(f.label)}</b></li>`).join('')}${n.new_sites.map(s => `<li>New site: <b>${esc(s)}</b></li>`).join('')}
        ${n.new_list_values.map(v => `<li>New ${esc(v.list.replace(/_/g, ' ').replace(/s$/, ''))}: <b>${esc(v.value)}</b></li>`).join('')}</ul></div>
        <div class="imp-bar"><div class="grow">Or skip those columns and import the rest.</div><button type="button" class="btn btn-outline" id="back">← Back to columns</button></div>`;
    }
    const r = st.result;
    const extra = [
      r.new_fields.length && `New fields: ${r.new_fields.map(f => f.label).join(', ')}`,
      r.new_sites.length && `New sites: ${r.new_sites.join(', ')}`,
      r.new_list_values.length && `New choices: ${r.new_list_values.map(v => v.value).join(', ')}`,
    ].filter(Boolean);
    return `<div class="iepanel imp-done" role="status"><div class="imp-ico" aria-hidden="true">✅</div><div class="grow">
        <div class="t">${plural(r.created, 'employee')} added${r.updated ? `, ${plural(r.updated, 'employee')} updated` : ''}</div>
        ${extra.map(x => `<div class="s">${esc(x)}</div>`).join('')}</div></div>
      <div class="imp-bar"><div class="grow">From ${esc(st.name)}.</div><button type="button" class="btn btn-outline" id="again">Import another file</button><a class="btn btn-success" href="#/employees">Open employees</a></div>`;
  }

  function bind() {
    const el = st.el;
    const on = (sel, fn) => { const b = $(sel, el); if (b) b.onclick = fn; };
    const input = $('#impFile', el);
    if (input) input.onchange = () => input.files[0] && readFile(input.files[0]);
    const drop = $('#drop', el);
    if (drop) {
      drop.ondragover = (ev) => { ev.preventDefault(); drop.classList.add('over'); };
      drop.ondragleave = () => drop.classList.remove('over');
      drop.ondrop = (ev) => { ev.preventDefault(); drop.classList.remove('over'); if (ev.dataTransfer.files[0]) readFile(ev.dataTransfer.files[0]); };
    }
    el.querySelectorAll('[data-col]').forEach(s => s.onchange = () => {
      st.choice[st.preview.headers[Number(s.dataset.col)]] = s.value;
      render();
      const again = $(`[data-col="${s.dataset.col}"]`, st.el); if (again) again.focus();
    });
    el.querySelectorAll('input[name=impMode]').forEach(r => r.onchange = () => { st.mode = r.value; });
    on('#changeFile', () => { reset(); render(); });
    on('#again', () => { reset(); render(); });
    on('#back', () => { st.step = 2; st.errors = st.needs = st.error = null; render(); });
    on('#commit', commit);
  }

  async function readFile(f) {
    st.error = null;
    if (!/\.xlsx$/i.test(f.name)) { st.error = 'Choose an .xlsx file. Save older .xls files as .xlsx in Excel first.'; return render(); }
    if (f.size > MAX) { st.error = 'The file is larger than 10 MB.'; return render(); }
    st.busy = true; render();
    try {
      const url = await new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = () => rej(new Error('Could not read the file.')); r.readAsDataURL(f); });
      st.file = String(url).slice(String(url).indexOf(',') + 1);
      const [preview, schema] = await Promise.all([api('POST', '/api/import/employees/preview', { file: st.file }), api('GET', '/api/schema/employee')]);
      st.preview = preview; st.schema = schema; st.name = f.name; st.step = 2;
      st.choice = Object.fromEntries(preview.headers.map(h => [h, toChoice(preview.mapping[h])]));
    } catch (e) { st.error = e.message; st.file = null; }
    st.busy = false; render();
  }

  async function commit() {
    st.error = null;
    const picked = Object.values(st.choice).filter(v => v !== 'skip' && v !== 'new_field');
    if (!picked.includes('core:staff_id')) { st.error = `Match one column to ${label('staff_id')}: Rostr finds employees by it.`; return render(); }
    if (new Set(picked).size !== picked.length) { st.error = 'Two columns go to the same field. Skip one of them.'; return render(); }
    const mapping = {};
    for (const h of st.preview.headers) {
      const c = st.choice[h];
      if (c === 'skip') mapping[h] = { action: 'skip' };
      else if (c === 'new_field') mapping[h] = { action: 'new_field', suggested_type: st.preview.mapping[h].suggested_type || 'text' };
      else { const [action, key] = c.split(':'); mapping[h] = { action, key }; }
    }
    st.busy = true; render();
    try {
      st.result = await api('POST', '/api/import/employees/commit', { file: st.file, mapping, mode: st.mode });
      st.step = 3;
    } catch (e) {
      if (e.code === 'import_errors') { st.errors = e.data.errors; st.step = 3; } else if (e.code === 'needs_manager') { st.needs = e.data.needs; st.step = 3; } else st.error = e.message;
    }
    st.busy = false; render();
    const h = $('.imp-errors h3, .imp-done .t, .error-message.show', st.el); if (h) { h.setAttribute('tabindex', '-1'); h.focus(); }
  }

  window.Screens = window.Screens || {};
  window.Screens.import = {
    show(el) { st.el = el; if (st.step === 3 && st.result) reset(); render(); },
  };
})();
