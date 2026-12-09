'use strict';
// Quick find (4d): Ctrl+K (or Cmd+K) from anywhere opens a palette that finds employees, sites and screens.
// Arrow keys move, Enter opens, Esc closes and puts focus back. Searches a list loaded when it opens; sends nothing.

(() => {
  const MAX = { employees: 6, sites: 4, screens: 6 };
  const SETTINGS = [['fields', 'Custom fields'], ['statuses', 'Statuses'], ['lists', 'Sites and lists'], ['calendar', 'Calendar and holidays'],
    ['users', 'Users'], ['backups', 'Backups'], ['workspace', 'Workspace'], ['account', 'Your password']];
  const st = { el: null, back: null, data: null, items: [], sel: 0 };

  const norm = (s) => String(s ?? '').toLowerCase();
  function screens() {
    const tabs = ROUTES.map(r => ({ kind: 'screen', icon: r.icon, t: r.label, s: 'Screen', href: `#/${r.path}` }));
    const sets = SETTINGS.filter(([k]) => isManager() || k === 'account').map(([k, l]) => ({ kind: 'screen', icon: '⚙️', t: `Settings: ${l}`, s: 'Settings', href: `#/settings/${k}` }));
    const share = { kind: 'action', icon: '📤', t: "Share today's report", s: 'Copy or print the day in numbers', run: () => window.Screens.dashboard.share() };
    return [...tabs, share, ...sets];
  }

  async function load() {
    const [emps, sites, statuses] = await Promise.all([allEmployees(), api('GET', '/api/sites?size=500&sort=name'), api('GET', '/api/statuses?includeArchived=1')]);
    const siteName = new Map(sites.items.map(s => [s.id, s.name]));
    const label = new Map(statuses.map(s => [s.value, s]));
    st.data = {
      employees: emps.map(e => ({ kind: 'employee', id: e.id, t: e.name, s: [e.staff_id, e.position, siteName.get(e.site_id)].filter(Boolean).join(' · '),
        pill: (label.get(e.status) || { label: e.status }).label, group: (label.get(e.status) || {}).group, hay: norm([e.name, e.staff_id, e.position, siteName.get(e.site_id)].join(' ')) })),
      sites: sites.items.map(s => ({ kind: 'site', id: s.id, icon: '📍', t: s.name, s: 'Site · show its employees', hay: norm(s.name) })),
    };
  }

  function search(q) {
    const words = norm(q).split(/\s+/).filter(Boolean);
    const hit = (x) => words.every(w => (x.hay || norm(x.t + ' ' + x.s)).includes(w));
    const all = screens();
    if (!words.length) return [{ head: 'Go to' }, ...all.slice(0, ROUTES.length + 1)];
    const groups = [
      ['Employees', st.data ? st.data.employees.filter(hit).slice(0, MAX.employees) : []],
      ['Sites', st.data ? st.data.sites.filter(hit).slice(0, MAX.sites) : []],
      ['Screens', all.filter(hit).slice(0, MAX.screens)],
    ];
    return groups.flatMap(([head, list]) => (list.length ? [{ head }, ...list] : []));
  }

  function draw() {
    const q = $('#qkInput', st.el).value;
    st.items = search(q);
    const opts = st.items.filter(i => !i.head);
    st.sel = Math.min(st.sel, Math.max(0, opts.length - 1));
    let n = -1;
    $('#qkList', st.el).innerHTML = opts.length ? st.items.map(i => {
      if (i.head) return `<li class="ux-label qk-head" role="presentation">${esc(i.head)}</li>`;
      n++;
      const pill = i.pill ? `<span class="pill qk-pill g-${esc(i.group || 'inactive')}">${esc(i.pill)}</span>` : '';
      const lead = i.kind === 'employee' ? `<span class="ava" aria-hidden="true">${esc(initials(i.t))}</span>` : `<span class="qk-ico" aria-hidden="true">${i.icon}</span>`;
      return `<li class="wrow${n === st.sel ? ' sel' : ''}" role="option" id="qk${n}" data-n="${n}" aria-selected="${n === st.sel}">${lead}<div class="grow"><div class="t">${esc(i.t)}</div><div class="s">${esc(i.s)}</div></div>${pill}</li>`;
    }).join('') : `<li class="qk-empty" role="presentation">Nothing matches “${esc(q)}”. Try part of a name, a badge number or a site.</li>`;
    const input = $('#qkInput', st.el);
    if (opts.length) input.setAttribute('aria-activedescendant', 'qk' + st.sel); else input.removeAttribute('aria-activedescendant');
    $('#qkCount', st.el).textContent = q ? plural(opts.length, 'result') : '';
    const cur = $('#qk' + st.sel, st.el); if (cur) cur.scrollIntoView({ block: 'nearest' });
  }

  function choose(n) {
    const it = st.items.filter(i => !i.head)[n];
    if (!it) return;
    close(false);
    if (it.kind === 'employee' || it.kind === 'site') {
      window.Screens.employees.openOn = it.kind === 'employee' ? { id: it.id } : { site_id: it.id };
      if (location.hash === '#/employees') route(); else location.hash = '#/employees';
    } else if (it.kind === 'action') it.run();
    else if (location.hash === it.href) route(); else location.hash = it.href;
  }

  function open() {
    if (st.el) return $('#qkInput', st.el).focus();
    st.back = document.activeElement; st.sel = 0;
    st.el = document.createElement('div');
    st.el.className = 'modal active qk-modal';
    st.el.innerHTML = `<div class="modal-content ux-palette" role="dialog" aria-modal="true" aria-label="Quick find">
      <div class="q"><span aria-hidden="true">🔍</span><input id="qkInput" type="text" role="combobox" aria-expanded="true" aria-controls="qkList" aria-autocomplete="list"
        aria-label="Find an employee, site or screen" placeholder="Find an employee, site or screen" autocomplete="off" spellcheck="false">
        <span class="sr-only" id="qkCount" aria-live="polite"></span><span class="kbd" aria-hidden="true">Esc</span></div>
      <ul class="qk-list" id="qkList" role="listbox" aria-label="Results"></ul>
      <div class="qk-foot" aria-hidden="true"><span class="kbd">↑</span><span class="kbd">↓</span> move · <span class="kbd">Enter</span> open · <span class="kbd">Esc</span> close</div></div>`;
    document.body.append(st.el);
    const input = $('#qkInput', st.el);
    input.oninput = () => { st.sel = 0; draw(); };
    input.onkeydown = (ev) => {
      const count = st.items.filter(i => !i.head).length;
      if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') {
        ev.preventDefault();
        if (count) { st.sel = (st.sel + (ev.key === 'ArrowDown' ? 1 : -1) + count) % count; draw(); }
      } else if (ev.key === 'Enter') { ev.preventDefault(); choose(st.sel); } else if (ev.key === 'Escape') { ev.preventDefault(); ev.stopPropagation(); close(true); }
    };
    $('#qkList', st.el).onclick = (ev) => { const li = ev.target.closest('[data-n]'); if (li) choose(Number(li.dataset.n)); };
    st.el.onmousedown = (ev) => { if (ev.target === st.el) close(true); };
    draw();
    input.focus();
    load().then(() => { if (st.el) draw(); }).catch(e => { if (st.el) $('#qkList', st.el).innerHTML = `<li class="qk-empty" role="alert">${esc(e.message)}</li>`; });
  }

  function close(restore) {
    if (!st.el) return;
    st.el.remove(); st.el = null; st.data = null;
    if (restore && st.back && st.back.isConnected) st.back.focus();
  }

  document.addEventListener('keydown', (ev) => {
    if (!(ev.ctrlKey || ev.metaKey) || ev.altKey || ev.key.toLowerCase() !== 'k') return;
    if (!me || !me.user || !document.getElementById('mainApp').classList.contains('active')) return;
    ev.preventDefault();
    open();
  });

  window.QuickFind = { open };
})();
