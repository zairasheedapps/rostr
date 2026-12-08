'use strict';
// Manpower screen (4c): seats needed per site and position against the people in them (GET /api/manpower).
// Managers press "Set seats" to edit the needed numbers in place; each change saves on its own, with Undo.

(() => {
  const st = { el: null, mp: null, reqs: [], sites: [], positions: [], editing: false };

  async function load() {
    const [mp, reqs, sites, positions] = await Promise.all([
      api('GET', '/api/manpower'), api('GET', '/api/requirements'), api('GET', '/api/sites?size=500&sort=name'), api('GET', '/api/lists/positions'),
    ]);
    Object.assign(st, { mp, reqs, sites: sites.items, positions: positions.map(p => p.value) });
  }

  const reqOf = (siteId, position) => st.reqs.find(r => r.site_id === siteId && r.position === position);
  const gapCell = (r) => {
    if (r.shortage) return `<td class="num mp-short"><span aria-hidden="true">−${r.shortage}</span><span class="sr-only">${r.shortage} short</span></td>`;
    if (r.excess && r.required) return `<td class="num mp-over"><span aria-hidden="true">+${r.excess}</span><span class="sr-only">${r.excess} above the plan</span></td>`;
    if (!r.required) return `<td class="num mp-none">No seats set</td>`;
    return '<td class="num mp-ok"><span aria-hidden="true">✅</span><span class="sr-only">Full</span></td>';
  };
  const gapTotal = (t) => (t.gap < 0 ? `<span class="mp-short">−${-t.gap}</span>` : t.gap > 0 ? `<span class="mp-over">+${t.gap}</span>` : '<span aria-hidden="true">✅</span><span class="sr-only">Full</span>');

  function render() {
    const el = st.el;
    if (!el || !el.isConnected) return;
    const t = st.mp.total;
    const manager = isManager();
    const filled = t.required ? Math.round(((t.required - t.shortage) / t.required) * 100) : null;
    const siteCount = new Set(st.mp.rows.filter(r => r.required).map(r => r.site_id)).size;
    // In edit mode every live site shows, so a site without seats yet can get some.
    const cards = st.editing ? st.sites.map(s => st.mp.site_totals.find(x => x.site_id === s.id) || { site_id: s.id, site: s.name, required: 0, roster: 0, gap: 0, empty: true })
      : st.mp.site_totals;

    el.innerHTML = `
      <div class="page-head">
        <div><h2><span aria-hidden="true">📐</span> Manpower</h2><p>Seats needed and people actually in them, by site and position.</p></div>
        <div class="emp-row" style="margin:0">
          <a class="btn btn-info" href="/api/export/manpower" download><span aria-hidden="true">📥</span> Export Excel</a>
          ${manager ? `<button type="button" class="btn ${st.editing ? 'btn-outline' : 'btn-success'}" id="editSeats" aria-pressed="${st.editing}">${st.editing ? 'Done' : '+ Set seats'}</button>` : ''}
        </div>
      </div>
      <div class="mp-tiles">
        <div class="mp-tile req"><div class="k"><span aria-hidden="true">📋</span> Required</div><div class="n">${t.required}</div><div class="s">seats across ${plural(siteCount, 'site')}</div></div>
        <div class="mp-tile act"><div class="k"><span aria-hidden="true">👷</span> Actual</div><div class="n">${t.roster}</div><div class="s">people in a seat</div></div>
        <div class="mp-tile short"><div class="k"><span aria-hidden="true">🔴</span> Short</div><div class="n">${t.shortage}</div><div class="s">${t.to_be_filled ? `${t.to_be_filled} to refill, ${t.to_be_added} new` : 'positions to fill'}</div></div>
        <div class="mp-tile leave"><div class="k"><span aria-hidden="true">🌴</span> On leave</div><div class="n">${st.mp.rows.reduce((n, r) => n + r.on_leave, 0)}</div><div class="s">still hold their seat</div></div>
        <div class="mp-tile ok"><div class="k"><span aria-hidden="true">✅</span> Staffed</div><div class="n">${filled === null ? '—' : filled + '%'}</div><div class="s">${filled === null ? 'no seats set yet' : 'of seats filled'}</div></div>
      </div>
      ${st.editing ? '<div class="notice info" style="margin-bottom:16px"><span aria-hidden="true">✏️</span> Change a number and press Enter or leave the box: it saves right away. 0 removes the need for that position.</div>' : ''}
      ${cards.length ? `<div class="mp-grid">${cards.map(c => siteCard(c)).join('')}</div>`
        : `<div class="card stub"><div class="stub-icon" aria-hidden="true">📐</div><div class="t">No seats set yet</div><div class="s">${manager ? 'Press “+ Set seats” to say how many people each site needs.' : 'A manager sets how many people each site needs.'}</div></div>`}
      <div class="mp-note"><div class="k"><span aria-hidden="true">📝</span> Notes</div>Gap = actual minus needed. Employees on leave still count as actual.
        ${t.required ? `Grand total: ${t.roster} of ${t.required} seats${t.shortage ? `, ${t.shortage} short` : ''}${t.excess ? `, ${t.excess} above the plan` : ''}.` : ''}</div>`;
    bind();
  }

  function siteCard(c) {
    const rows = st.mp.rows.filter(r => r.site_id === c.site_id);
    const missing = st.positions.filter(p => !rows.some(r => r.position === p));
    return `<section class="mp-site" aria-label="${esc(c.site)}">
      <div class="mp-head"><h3><span aria-hidden="true">📁</span> ${esc(c.site)}</h3><span>${plural(rows.length, 'position')}</span></div>
      <table class="mp-table">
        <thead><tr><th scope="col">Position</th><th scope="col">Needed</th><th scope="col">Actual</th><th scope="col">Gap</th></tr></thead>
        <tbody>${rows.map(r => `<tr><th scope="row">${esc(r.position)}${r.on_leave ? `<div class="s">${r.on_leave} on leave</div>` : ''}${r.to_be_filled ? `<div class="s">${plural(r.to_be_filled, 'seat')} to refill</div>` : ''}</th>
          <td class="num mp-need">${st.editing ? `<input type="number" min="0" max="100000" step="1" class="mp-in" value="${r.required}" data-site="${r.site_id}" data-pos="${esc(r.position)}" aria-label="Seats needed: ${esc(c.site)}, ${esc(r.position)}">` : r.required}</td>
          <td class="num mp-act">${r.roster}</td>${gapCell(r)}</tr>`).join('')}
          ${st.editing && missing.length ? `<tr class="mp-add"><th scope="row"><select data-addpos="${c.site_id}" aria-label="Add a position at ${esc(c.site)}"><option value="">+ Add position</option>${missing.map(p => `<option>${esc(p)}</option>`).join('')}</select></th>
            <td class="num"><input type="number" min="0" step="1" class="mp-in" data-addn="${c.site_id}" aria-label="Seats needed for the new position at ${esc(c.site)}" placeholder="0"></td>
            <td colspan="2"><button type="button" class="btn btn-small btn-success" data-addbtn="${c.site_id}">Add</button></td></tr>` : ''}
          ${!rows.length && !st.editing ? '<tr><td colspan="4" class="s">No positions yet.</td></tr>' : ''}</tbody>
        ${rows.length ? `<tfoot><tr><th scope="row">Site total</th><td class="num">${c.required}</td><td class="num">${c.roster}</td><td class="num">${gapTotal(c)}</td></tr></tfoot>` : ''}
      </table></section>`;
  }

  async function setSeats(siteId, position, required, input) {
    const old = reqOf(siteId, position);
    if (old ? old.required === required : required === 0) return;
    const site = (st.sites.find(s => s.id === siteId) || {}).name;
    try {
      if (required === 0) await api('DELETE', `/api/requirements/${old.id}`); // 0 = not needed: drop the row
      else await api('POST', '/api/requirements', { site_id: siteId, position, required, notes: old ? old.notes : null });
      await load(); render();
      const undo = async () => {
        try {
          if (old) await api('POST', '/api/requirements', { site_id: siteId, position, required: old.required, notes: old.notes });
          else { const now = reqOf(siteId, position); if (now) await api('DELETE', `/api/requirements/${now.id}`); }
          await load(); render(); toast(`Put back: ${site} · ${position}`);
        } catch (e) { toast(e.message, 'error'); }
      };
      toast(required ? `Saved: ${site} · ${position} needs ${required}` : `Removed: ${site} · ${position}`, 'success', undo);
      const again = input && st.el.querySelector(`.mp-in[data-site="${siteId}"][data-pos="${CSS.escape(position)}"]`);
      if (again) again.focus();
    } catch (e) { toast(e.message, 'error'); if (input) input.value = old ? old.required : 0; }
  }

  const whole = (v) => (/^\d+$/.test(String(v).trim()) ? Number(v) : null);

  function bind() {
    const el = st.el;
    const b = $('#editSeats', el); if (b) b.onclick = () => { st.editing = !st.editing; render(); $('#editSeats', st.el).focus(); };
    for (const i of el.querySelectorAll('.mp-in[data-pos]')) {
      const commit = () => {
        const n = whole(i.value);
        if (n === null) { toast('Seats needed must be a whole number, 0 or more.', 'error'); i.value = (reqOf(Number(i.dataset.site), i.dataset.pos) || { required: 0 }).required; return; }
        setSeats(Number(i.dataset.site), i.dataset.pos, n, i);
      };
      i.onchange = commit;
      i.onkeydown = (ev) => { if (ev.key === 'Enter') { ev.preventDefault(); i.blur(); } };
    }
    for (const btn of el.querySelectorAll('[data-addbtn]')) btn.onclick = () => {
      const id = btn.dataset.addbtn;
      const pos = $(`[data-addpos="${id}"]`, el).value;
      const n = whole($(`[data-addn="${id}"]`, el).value || '0');
      if (!pos) return toast('Choose a position to add.', 'error');
      if (n === null) return toast('Seats needed must be a whole number, 0 or more.', 'error');
      setSeats(Number(id), pos, n, null);
    };
  }

  window.Screens = window.Screens || {};
  window.Screens.manpower = {
    async show(el) {
      st.el = el;
      if (!st.mp) el.innerHTML = '<p class="s">Loading manpower…</p>';
      await loadInto(el, load, render);
    },
  };
})();
