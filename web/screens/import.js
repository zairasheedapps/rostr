'use strict';
// Import: Excel import of employees in four steps. 1 Choose file: /api/import/employees/preview suggests a mapping and
// stores nothing. 2 Match columns: each sheet column -> a Rostr field, a new field, or skip. 3 Check rows: a dry run
// (commit with dry_run, rolled back on the server) counts new, existing and problem rows. 4 Done: the real commit.

(() => {
  const MAX = 10 * 1024 * 1024;
  const CORE = ['staff_id', 'name', 'status', 'site_id', 'position', 'shift', 'vendor', 'joining_date', 'last_working_date'];
  const TYPE_NAMES = { text: 'text', longtext: 'long text', number: 'number', date: 'date', select: 'list', yesno: 'yes/no', phone: 'phone', email: 'email' };
  const st = { el: null, step: 1, file: null, name: '', preview: null, schema: null, auto: {}, choice: {}, mode: 'upsert', skipBad: true, check: null, needs: null, result: null, error: null, busy: false };

  const reset = () => Object.assign(st, { step: 1, file: null, name: '', preview: null, auto: {}, choice: {}, mode: 'upsert', skipBad: true, check: null, needs: null, result: null, error: null });

  // value of a mapping in the <select>: core:key, custom:key, new_field, skip
  const toChoice = (m) => (m.action === 'core' || m.action === 'custom' ? `${m.action}:${m.key}` : m.action === 'new_field' && isManager() ? 'new_field' : 'skip');
  const label = (key) => (st.schema.core.find(d => d.key === key) || {}).label || key;
  const fieldLabel = (c) => {
    const [a, k] = c.split(':');
    return a === 'core' ? label(k) : (st.schema.custom.find(f => f.key === k) || {}).label || k;
  };
  const isField = (c) => c !== 'skip' && c !== 'new_field';
  const headerFor = (c) => st.preview.headers.find(h => st.choice[h] === c);

  function render() {
    const el = st.el;
    if (!el || !el.isConnected) return;
    if (!canWrite()) {
      el.innerHTML = `${head()}<div class="notice" role="note">Importing changes employees, so it is for managers and supervisors. Ask one of them to import the file.</div>`;
      return;
    }
    const steps = ['Choose file', 'Match columns', 'Check rows', 'Done'];
    el.innerHTML = `<div class="imp-page">${head()}
      <ol class="imp-steps" aria-label="Import steps">${steps.map((l, i) => {
        const n = i + 1, cls = n < st.step ? 'done' : n === st.step ? 'now' : '';
        return `<li class="${cls}"${n === st.step ? ' aria-current="step"' : ''}><span class="n" aria-hidden="true">${n < st.step ? '✓' : n}</span>${l}${n < st.step ? '<span class="sr-only"> (done)</span>' : ''}</li>`;
      }).join('')}</ol>
      ${st.error ? `<div class="error-message show" role="alert">${esc(st.error)}</div>` : ''}
      ${[upload, match, check, done][st.step - 1]()}</div>`;
    bind();
  }

  const head = () => `<div class="page-head"><div><h2><span aria-hidden="true">📥</span> Import employees</h2><p>Nothing is saved until the last step.</p></div>
    <a class="btn btn-ghost" href="/api/export/employees" download><span aria-hidden="true">📄</span> Download a template</a></div>`;

  const fileCard = () => `<div class="iepanel imp-file"><div class="imp-ico" aria-hidden="true">📊</div>
    <div class="grow"><div class="t">${esc(st.name)}</div><div class="s">${plural(st.preview.row_count, 'row')} · ${plural(st.preview.headers.length, 'column')}</div></div>
    <button type="button" class="btn btn-small btn-ghost" id="changeFile">Change file</button></div>`;

  // ---- 1 Choose file ----
  const upload = () => `<div class="iepanel imp-drop" id="drop">
      <div class="imp-ico" aria-hidden="true">📊</div>
      <div class="grow"><div class="t">Choose an Excel file (.xlsx), or drop it here</div><div class="s">Row 1 holds the column names. Up to 10 MB and 5,000 rows. A Staff ID column is needed.</div></div>
      <label class="btn" for="impFile">Choose file</label><input type="file" id="impFile" accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" class="sr-only">
    </div>${st.busy ? '<p class="s" role="status">Reading the file…</p>' : ''}`;

  // ---- 2 Match columns ----
  function match() {
    const p = st.preview;
    const opts = [
      ...CORE.map(k => [`core:${k}`, label(k)]),
      ...st.schema.custom.map(f => [`custom:${f.key}`, `${f.label} (custom)`]),
    ];
    const sample = (h) => p.sample.map(r => r[h]).filter(v => v !== null && v !== undefined && v !== '').slice(0, 2).map(String).join(' · ') || 'No values in the first rows';
    const used = Object.values(st.choice).filter(isField);
    const row = (h) => {
      const i = p.headers.indexOf(h), m = p.mapping[h], c = st.choice[h];
      const dup = isField(c) && used.filter(v => v === c).length > 1;
      const tag = c === 'skip' ? ['skip', 'Skipped'] : c === 'new_field' ? ['new', '＋ New'] : c === st.auto[h] ? ['auto', '✓ Found it'] : ['you', 'You chose'];
      return `<div class="imp-row${c === 'skip' ? ' off' : ''}">
        <div class="col"><div class="h">${esc(h)}</div><div class="smp">${esc(sample(h))}</div></div>
        <div class="arrow" aria-hidden="true">→</div>
        <div><select data-col="${i}" aria-label="Rostr field for ${esc(h)}"${dup ? ' aria-invalid="true"' : ''} class="${isField(c) ? 'on' : c === 'skip' ? 'off' : ''}">
          ${opts.map(([v, l]) => `<option value="${esc(v)}"${c === v ? ' selected' : ''}>${esc(l)}</option>`).join('')}
          ${isManager() ? `<option value="new_field"${c === 'new_field' ? ' selected' : ''}>New field “${esc(h)}” · ${esc(TYPE_NAMES[m.suggested_type || 'text'] || 'text')}</option>` : ''}
          <option value="skip"${c === 'skip' ? ' selected' : ''}>Don’t import</option></select>
          ${dup ? '<div class="imp-warn">Two columns go to this field. Change one of them.</div>' : ''}</div>
        <span class="imp-tag ${tag[0]}">${tag[1]}</span></div>`;
    };
    const groups = [
      ['Matched', p.headers.filter(h => isField(st.choice[h])), ''],
      ['New fields', p.headers.filter(h => st.choice[h] === 'new_field'), ' — added to every employee'],
      ['Not imported', p.headers.filter(h => st.choice[h] === 'skip'), ''],
    ].filter(g => g[1].length);
    const need = (key, note) => {
      const h = headerFor(`core:${key}`);
      return h ? `<span class="imp-chip">✓ ${esc(label(key))} ← ${esc(h)}</span>` : `<span class="imp-chip miss">✕ ${esc(label(key))}: ${note}</span>`;
    };
    const taken = p.headers.filter(h => st.choice[h] !== 'skip').length;
    return `${fileCard()}
      <div class="imp-need" role="group" aria-label="What Rostr needs"><span class="lbl">Rostr needs:</span>${need('staff_id', 'pick the column below')}${need('name', 'needed for new employees')}<span class="opt">Everything else is optional</span></div>
      ${groups.map(([t, hs, note]) => `<h3 class="imp-group">${t} · ${hs.length}<span>${note}</span></h3>${hs.map(row).join('')}`).join('')}
      <div class="imp-bar"><div class="grow"><strong>${taken} of ${plural(p.headers.length, 'column')}</strong> will be imported. Next, Rostr checks every row.</div>
        <button type="button" class="btn btn-outline" id="changeFile2">← Back</button><button type="button" class="btn btn-success" id="toCheck"${st.busy ? ' disabled' : ''}>Check rows →</button></div>`;
  }

  // ---- 3 Check rows ----
  function check() {
    if (st.needs) {
      const n = st.needs;
      return `<div class="iepanel imp-card imp-errors"><h3><span aria-hidden="true">⚠️</span> A manager must add these first</h3><ul class="imp-list">
        ${n.new_fields.map(f => `<li>New field: <b>${esc(f.label)}</b></li>`).join('')}${n.new_sites.map(s => `<li>New site: <b>${esc(s)}</b></li>`).join('')}
        ${n.new_list_values.map(v => `<li>New ${esc(v.list.replace(/_/g, ' ').replace(/s$/, ''))}: <b>${esc(v.value)}</b></li>`).join('')}</ul></div>
        <div class="imp-bar"><div class="grow">Or set those columns to “Don’t import” and check again.</div><button type="button" class="btn btn-outline" id="back">← Back to columns</button></div>`;
    }
    const r = st.check;
    if (!r) return `<p class="s" role="status">Checking every row…</p>`;
    const bad = r.skipped, existing = r.existing;
    const go = r.created + r.updated;
    const blocked = bad > 0 && !st.skipBad;
    const extra = [
      r.new_fields.length && plural(r.new_fields.length, 'field'),
      r.new_sites.length && `${plural(r.new_sites.length, 'site')} (${r.new_sites.join(', ')})`,
      r.new_list_values.length && plural(r.new_list_values.length, 'list choice'),
    ].filter(Boolean);
    const shown = st.preview.headers.filter(h => isField(st.choice[h]) || st.choice[h] === 'new_field');
    const rows = st.preview.sample.slice(0, 3);
    return `<div class="imp-tiles">
        <div class="imp-tile ok"><b>${r.created}</b><span>New employees</span></div>
        <div class="imp-tile have"><b>${existing}</b><span>Already in Rostr</span></div>
        <div class="imp-tile bad"><b>${bad}</b><span>Rows with a problem</span></div></div>
      ${existing ? `<div class="iepanel imp-card" role="radiogroup" aria-labelledby="impHave"><h3 id="impHave">${plural(existing, 'employee is', 'employees are')} already in Rostr</h3>
        <p class="s">Their Staff ID is in the file and in Rostr. Empty cells in the file never wipe a value.</p>
        <div class="imp-seg">
          <label><input type="radio" name="impMode" value="upsert"${st.mode === 'upsert' ? ' checked' : ''}><span>Update them from the file</span></label>
          <label><input type="radio" name="impMode" value="add_only"${st.mode === 'add_only' ? ' checked' : ''}><span>Leave them as they are</span></label></div></div>` : ''}
      ${bad ? `<div class="iepanel imp-card imp-errors"><h3><span aria-hidden="true">⚠️</span> ${plural(bad, 'row has', 'rows have')} a problem</h3>
        <p class="s">Row numbers are the Excel row numbers.</p>
        <div class="preview-table-wrap"><table class="preview-table imp-t"><thead><tr><th scope="col">Row</th><th scope="col">Column</th><th scope="col">Value</th><th scope="col">Problem</th></tr></thead><tbody>
        ${r.errors.map(e => `<tr><td class="num">${e.row}</td><td>${esc(e.field || '—')}</td><td>${esc(e.value ?? '—')}</td><td class="bad">${esc(cap(e.message))}</td></tr>`).join('')}</tbody></table></div>
        <label class="imp-check"><input type="checkbox" id="skipBad"${st.skipBad ? ' checked' : ''}> Skip ${bad === 1 ? 'this row' : `these ${bad} rows`} and import the rest</label>
        <p class="s">Or fix them in Excel, save, and choose the file again.</p></div>` : ''}
      ${rows.length && shown.length ? `<div class="iepanel imp-card"><h3>How the first rows will look</h3>
        <div class="preview-table-wrap"><table class="preview-table imp-t imp-prev"><thead><tr>${shown.map(h => `<th scope="col">${esc(st.choice[h] === 'new_field' ? h : fieldLabel(st.choice[h]))}</th>`).join('')}</tr></thead><tbody>
        ${rows.map(x => `<tr>${shown.map(h => `<td>${esc(x[h] ?? '—')}</td>`).join('')}</tr>`).join('')}</tbody></table></div></div>` : ''}
      <div class="imp-bar"><div class="grow"><strong>${[`${r.created} new`, r.updated && `${r.updated} updated`, r.kept && `${r.kept} left as they are`, bad && `${bad} skipped`].filter(Boolean).join(', ')}.</strong>${extra.length ? ` New: ${esc(extra.join(', '))}.` : ''}
        ${blocked ? '<br>Tick “Skip” above, or fix the file, to import.' : ''}</div>
        <button type="button" class="btn btn-outline" id="back">← Back to columns</button>
        <button type="button" class="btn btn-success" id="commit"${st.busy || blocked || !go ? ' disabled' : ''}><span aria-hidden="true">📥</span> Import ${plural(go, 'employee')}</button></div>`;
  }

  // ---- 4 Done ----
  function done() {
    const r = st.result;
    const extra = [
      r.new_fields.length && `New fields: ${r.new_fields.map(f => f.label).join(', ')}`,
      r.new_sites.length && `New sites: ${r.new_sites.join(', ')}`,
      r.new_list_values.length && `New choices: ${r.new_list_values.map(v => v.value).join(', ')}`,
      r.kept && `${plural(r.kept, 'employee')} already in Rostr left as they were`,
      r.skipped && `${plural(r.skipped, 'row')} with a problem skipped`,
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
      st.error = null;
      render();
      const again = $(`[data-col="${s.dataset.col}"]`, st.el); if (again) again.focus();
    });
    el.querySelectorAll('input[name=impMode]').forEach(r => r.onchange = () => { st.mode = r.value; runCheck(`input[name=impMode][value=${r.value}]`); });
    const sk = $('#skipBad', el); if (sk) sk.onchange = () => { st.skipBad = sk.checked; render(); const a = $('#skipBad', st.el); if (a) a.focus(); };
    const restart = () => { reset(); render(); };
    on('#changeFile', restart); on('#changeFile2', restart); on('#again', restart);
    on('#back', () => { st.step = 2; st.check = st.needs = st.error = null; render(); });
    on('#toCheck', () => runCheck());
    on('#commit', commit);
  }

  async function readFile(f) {
    st.error = null;
    if (!/\.xlsx$/i.test(f.name)) { st.error = 'Choose an .xlsx file. Save older .xls or .csv files as .xlsx in Excel first.'; return render(); }
    if (f.size > MAX) { st.error = 'The file is larger than 10 MB.'; return render(); }
    st.busy = true; render();
    try {
      const url = await new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = () => rej(new Error('Could not read the file.')); r.readAsDataURL(f); });
      st.file = String(url).slice(String(url).indexOf(',') + 1);
      const [preview, schema] = await Promise.all([api('POST', '/api/import/employees/preview', { file: st.file }), api('GET', '/api/schema/employee')]);
      st.preview = preview; st.schema = schema; st.name = f.name; st.step = 2;
      st.choice = Object.fromEntries(preview.headers.map(h => [h, toChoice(preview.mapping[h])]));
      st.auto = { ...st.choice };
    } catch (e) { st.error = e.message; st.file = null; }
    st.busy = false; render();
    const first = $('[data-col]', st.el); if (first) first.focus();
  }

  function mapping() {
    const out = {};
    for (const h of st.preview.headers) {
      const c = st.choice[h];
      if (c === 'skip') out[h] = { action: 'skip' };
      else if (c === 'new_field') out[h] = { action: 'new_field', suggested_type: st.preview.mapping[h].suggested_type || 'text' };
      else { const [action, key] = c.split(':'); out[h] = { action, key }; }
    }
    return out;
  }

  // Dry run: the server does the whole import and rolls it back, so the counts and problems are exact.
  async function runCheck(refocus) {
    st.error = null;
    const picked = Object.values(st.choice).filter(isField);
    if (!picked.includes('core:staff_id')) { st.error = `Match one column to ${label('staff_id')}: Rostr finds employees by it.`; return render(); }
    if (new Set(picked).size !== picked.length) { st.error = 'Two columns go to the same field. Change one of them.'; return render(); }
    st.busy = true; st.step = 3; st.check = st.needs = null; render();
    try {
      st.check = await api('POST', '/api/import/employees/commit', { file: st.file, mapping: mapping(), mode: st.mode, dry_run: true });
    } catch (e) {
      if (e.code === 'needs_manager') st.needs = e.data.needs; else { st.error = e.message; st.step = 2; }
    }
    st.busy = false; render();
    const f = (refocus && $(refocus, st.el)) || $('.imp-tiles, .imp-errors h3, .error-message.show', st.el);
    if (f) { if (!refocus) f.setAttribute('tabindex', '-1'); f.focus(); }
  }

  async function commit() {
    st.error = null; st.busy = true; render();
    try {
      st.result = await api('POST', '/api/import/employees/commit', { file: st.file, mapping: mapping(), mode: st.mode, skip_bad_rows: st.skipBad });
      st.step = 4;
    } catch (e) {
      if (e.code === 'needs_manager') st.needs = e.data.needs; else st.error = e.message;
    }
    st.busy = false; render();
    const h = $('.imp-done .t, .error-message.show', st.el); if (h) { h.setAttribute('tabindex', '-1'); h.focus(); }
  }

  window.Screens = window.Screens || {};
  window.Screens.import = {
    show(el) { st.el = el; if (st.step === 4) reset(); render(); },
  };
})();
