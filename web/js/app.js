'use strict';
// Rostr page: boot, setup wizard, sign in, recovery, and the shell (header, tabs, hash router, dark mode, Lock).
// "Employee" everywhere: on screen, in code, in the API.

const $ = (s, el = document) => el.querySelector(s);
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);

let me = null;      // GET /api/me

// Shared by the screens in web/screens/.
const role = () => (me && me.user ? me.user.role : 'viewer');
const canWrite = () => role() === 'manager' || role() === 'supervisor'; // daily log, leave, employees
const isManager = () => role() === 'manager';                          // requirements, settings
const pad2 = (n) => String(n).padStart(2, '0');
const isoOf = (d) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`; // local calendar date, never UTC
const todayIso = () => isoOf(new Date());
const addDaysIso = (iso, n) => { const d = new Date(iso + 'T00:00:00'); d.setDate(d.getDate() + n); return isoOf(d); };
const dateOf = (iso) => new Date(String(iso).slice(0, 10) + 'T00:00:00');
const fmtDate = (d, opts = { day: 'numeric', month: 'short', year: 'numeric' }) => {
  if (!d) return '';
  const t = dateOf(d);
  return isNaN(t) ? d : t.toLocaleDateString('en-GB', opts);
};
const initials = (n) => String(n || '?').trim().split(/\s+/).slice(0, 2).map(w => w[0]).join('').toUpperCase();
// An employee's photo, or their initials when there is none. Decorative: the name is always next to it.
const photoHtml = (e) => (e.photo_at ? `<img src="/api/employees/${e.id}/photo?v=${encodeURIComponent(e.photo_at)}" alt="" loading="lazy">`
  : `<span class="ini">${esc(initials(e.name))}</span>`);
// Shrinks a picked picture to at most 480x640 JPEG in the page, so uploads stay small (the server takes up to 600 KB).
function shrinkPhoto(file) {
  return new Promise((resolve, reject) => {
    if (!/^image\/(jpeg|png|webp)$/.test(file.type)) return reject(new Error('Pick a JPEG, PNG or WebP picture.'));
    const img = new Image();
    const url = URL.createObjectURL(file);
    img.onload = () => {
      URL.revokeObjectURL(url);
      const k = Math.min(1, 480 / img.width, 640 / img.height);
      const c = document.createElement('canvas');
      c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
      resolve(c.toDataURL('image/jpeg', 0.85));
    };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('This picture could not be read.')); };
    img.src = url;
  });
}
const plural = (n, one, many = one + 's') => `${n} ${n === 1 ? one : many}`;

// One toast at a time, role=status so screen readers hear it. onUndo adds an Undo button.
function toast(msg, kind = 'success', onUndo = null) {
  let t = document.getElementById('toast');
  if (!t) { t = document.createElement('div'); t.id = 'toast'; t.setAttribute('role', 'status'); document.body.append(t); }
  clearTimeout(t._hide);
  t.className = `toast ${kind} active${onUndo ? ' ux-toast' : ''}`;
  t.innerHTML = `<span aria-hidden="true">${kind === 'error' ? '⚠️' : '✅'}</span> ${esc(msg)}` +
    (onUndo ? ` <button type="button" class="undo">Undo</button> <span class="s">(Ctrl + Z)</span>` : '');
  const u = t.querySelector('.undo'); if (u) u.onclick = (ev) => { ev.stopPropagation(); t.classList.remove('active'); onUndo(); };
  t.onclick = () => t.classList.remove('active');
  t._hide = setTimeout(() => t.classList.remove('active'), onUndo ? 12000 : 5000);
}

// In-page dialog over everything (never window.confirm/prompt). Esc, the ✕ and a click outside close it;
// focus goes back where it was. body/footer are HTML; returns { el, close }.
function openDialog({ title, body, footer = '', width = 520, onClose = null, cls = '' }) {
  const back = document.activeElement;
  const id = 'dlg' + Math.random().toString(36).slice(2, 8);
  const el = document.createElement('div');
  el.className = 'modal active' + (cls ? ' ' + cls : '');
  el.setAttribute('role', 'dialog'); el.setAttribute('aria-modal', 'true'); el.setAttribute('aria-labelledby', id + 't');
  el.innerHTML = `<div class="modal-content" style="max-width:${width}px">
    <div class="modal-header"><h2 id="${id}t">${esc(title)}</h2><button type="button" class="modal-close-btn" data-close aria-label="Close">✕</button></div>
    <div class="dlg-body">${body}</div>${footer ? `<div class="modal-footer">${footer}</div>` : ''}</div>`;
  let open = true;
  const close = () => {
    if (!open) return; open = false;
    el.remove();
    if (onClose) onClose();
    if (back && back.isConnected) back.focus();
  };
  el.addEventListener('keydown', (ev) => { if (ev.key === 'Escape') { ev.preventDefault(); ev.stopPropagation(); close(); } });
  el.addEventListener('mousedown', (ev) => { if (ev.target === el) close(); });
  el.querySelectorAll('[data-close]').forEach(b => b.onclick = close);
  document.body.append(el);
  const first = el.querySelector('.dlg-body input, .dlg-body select, .dlg-body textarea, .modal-footer .btn:last-child');
  (first || el.querySelector('[data-close]')).focus();
  return { el, close };
}

// Asks before something that cannot be undone. ask = { label, type } adds an input whose value is returned.
// Resolves to false (cancelled), true, or the typed value.
function confirmBox({ title, text, ok = 'OK', danger = false, ask = null, ask2 = null }) {
  return new Promise((resolve) => {
    let done = false;
    const field = (a, n) => (a ? `<div class="form-group"><label for="cfIn${n}">${esc(a.label)}</label><input id="cfIn${n}" type="${a.type || 'text'}" autocomplete="off"></div>` : '');
    const d = openDialog({
      title, width: 480,
      body: `<p class="dlg-text">${esc(text)}</p><div class="error-message" id="cfErr" role="alert"></div>${field(ask, 1)}${field(ask2, 2)}`,
      footer: `<button type="button" class="btn btn-ghost" data-close>Cancel</button><button type="button" class="btn ${danger ? 'btn-danger' : 'btn-success'}" id="cfOk">${esc(ok)}</button>`,
      onClose: () => { if (!done) resolve(false); },
    });
    d.el.querySelectorAll('[data-close]').forEach(b => b.onclick = d.close);
    const go = () => {
      const v1 = ask ? d.el.querySelector('#cfIn1').value : null;
      const v2 = ask2 ? d.el.querySelector('#cfIn2').value : null;
      if ((ask && !v1) || (ask2 && !v2)) { const e = d.el.querySelector('#cfErr'); e.textContent = 'Fill in every box first.'; e.classList.add('show'); return; }
      done = true; d.close();
      resolve(ask2 ? [v1, v2] : ask ? v1 : true);
    };
    d.el.querySelector('#cfOk').onclick = go;
    d.el.querySelectorAll('input').forEach(i => i.onkeydown = (ev) => { if (ev.key === 'Enter') { ev.preventDefault(); go(); } });
  });
}

// Loads a screen's data, then draws it; a failed load shows the error instead.
async function loadInto(el, load, render) {
  try { await load(); } catch (e) {
    if (el.isConnected) el.innerHTML = `<div class="error-message show" role="alert">${esc(e.message)}</div>`;
    return;
  }
  if (el.isConnected) render();
}

// Every live employee, all pages.
async function allEmployees() {
  const all = [];
  for (let page = 1; ; page++) {
    const r = await api('GET', `/api/employees?size=500&page=${page}&sort=name`);
    all.push(...r.items);
    if (all.length >= r.total || !r.items.length) return all;
  }
}
let mode = 'local'; // 'local' or 'hosted'

async function api(method, url, body) {
  const r = await fetch(url, {
    method, credentials: 'same-origin',
    headers: body ? { 'content-type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) {
    if (r.status === 401 && data.code === 'unauthorized' && me) { me = null; showSignIn(); } // session ended mid-use
    const e = new Error(cap(data.error || 'Something went wrong. Try again.'));
    e.status = r.status; e.code = data.code; e.data = data; // data keeps extras such as the clashing leave on a 409
    throw e;
  }
  return data;
}

async function boot(username) {
  try {
    const s = await api('GET', '/api/setup');
    mode = s.mode;
    if (s.needs_setup) return showSetupCompany();
    me = await api('GET', '/api/me');
    if (!me.user) return showSignIn(typeof username === 'string' ? username : '');
    showApp();
  } catch (e) {
    showCard(`${logo('Rostr', 'Could not reach Rostr')}<div class="error-message show" role="alert">${esc(e.message)}</div>
      <button type="button" class="login-btn" id="retryBtn">Try again</button>`, 'Rostr');
    $('#retryBtn').onclick = () => boot();
  }
}

// ---------------- card screens (setup, sign in, recovery) ----------------

const authScreen = $('#authScreen');
const mainApp = $('#mainApp');

function showCard(html, title) {
  window.onbeforeunload = null;
  document.title = title ? `Rostr · ${title}` : 'Rostr';
  mainApp.classList.remove('active');
  authScreen.innerHTML = `<div class="login-card">${html}</div>`;
  authScreen.hidden = false;
  const first = authScreen.querySelector('input:not([type=checkbox]), button.login-btn');
  if (first) first.focus();
}

const logo = (title, sub) => `<div class="login-logo"><img src="logo.svg" alt="" class="logo-img"><h1>${esc(title)}</h1>${sub ? `<p class="login-sub">${esc(sub)}</p>` : ''}</div>`;
const steps = (n) => `<div class="steps" aria-hidden="true">${[1, 2, 3].map(i => `<span${i <= n ? ' class="done"' : ''}></span>`).join('')}</div>`;
const errorBox = '<div class="error-message" id="formError" role="alert"></div>';
function showError(msg) { const b = $('#formError'); b.textContent = msg; b.classList.add('show'); }

// Runs fn with the submit button disabled, so a double click never sends twice; errors land in the error box.
async function busy(btn, fn) {
  btn.disabled = true;
  try { await fn(); } catch (e) { showError(e.message); } finally { if (btn.isConnected) btn.disabled = false; }
}

// Setup step 1: company and weekly days off. The wizard keeps its answers here until step 2 sends them.
const wizard = { company_name: '', weekly_off_days: [] };
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

function showSetupCompany() {
  showCard(`${logo('Set up Rostr', 'Step 1 of 3')}${steps(1)}${errorBox}
    <form class="login-form" id="f" novalidate>
      <div class="form-group">
        <label for="company">Company name</label>
        <input type="text" id="company" maxlength="100" autocomplete="organization" placeholder="e.g. Northwind Builders" value="${esc(wizard.company_name)}">
      </div>
      <fieldset class="form-group plain">
        <legend>Weekly days off</legend>
        <div class="chips">${DAYS.map((d, i) => `<button type="button" class="chip${wizard.weekly_off_days.includes(i) ? ' on' : ''}" data-day="${i}" aria-pressed="${wizard.weekly_off_days.includes(i)}">${d}</button>`).join('')}</div>
        <small>Days your sites are closed. You can change this later in Settings.</small>
      </fieldset>
      <button type="submit" class="login-btn">Next</button>
    </form>`, 'Set up');
  authScreen.querySelectorAll('.chip').forEach(c => c.onclick = () => {
    const on = c.classList.toggle('on');
    c.setAttribute('aria-pressed', on);
  });
  $('#f').onsubmit = (ev) => {
    ev.preventDefault();
    const name = $('#company').value.trim();
    if (!name) return showError('Enter your company name.');
    wizard.company_name = name;
    wizard.weekly_off_days = [...authScreen.querySelectorAll('.chip.on')].map(c => Number(c.dataset.day));
    showSetupAccount();
  };
}

// Setup step 2: the first manager account. Sends the whole setup.
function showSetupAccount() {
  showCard(`${logo('Your manager account', `${wizard.company_name} · Step 2 of 3`)}${steps(2)}${errorBox}
    <form class="login-form" id="f" novalidate>
      <div class="form-group"><label for="fullName">Your name</label><input type="text" id="fullName" maxlength="100" autocomplete="name"></div>
      <div class="form-group"><label for="username">Username</label><input type="text" id="username" maxlength="40" autocomplete="username" autocapitalize="none" spellcheck="false">
        <small>3 to 40 characters: letters, digits, dot, dash or underscore.</small></div>
      <div class="form-group"><label for="password">Password</label><input type="password" id="password" maxlength="128" autocomplete="new-password">
        <small>At least 8 characters.</small></div>
      ${mode === 'local' ? `<div class="form-group"><label class="toggle-label"><input type="checkbox" id="lock" checked> Ask for a password when Rostr opens</label>
        <small>Turn this off only if this PC is used by you alone.</small></div>` : ''}
      <button type="submit" class="login-btn">Create account</button>
    </form>
    <p class="login-foot"><button type="button" class="link-btn" id="backBtn">Back</button></p>`, 'Set up');
  $('#backBtn').onclick = showSetupCompany;
  const btn = authScreen.querySelector('.login-btn');
  $('#f').onsubmit = (ev) => {
    ev.preventDefault();
    const full_name = $('#fullName').value.trim(), username = $('#username').value.trim().toLowerCase(), password = $('#password').value;
    if (!full_name) return showError('Enter your name.');
    if (!/^[a-z0-9._-]{3,40}$/.test(username)) return showError('Username must be 3 to 40 characters: letters, digits, dot, dash or underscore.');
    if (password.length < 8) return showError('Password must be at least 8 characters.');
    if (password.toLowerCase() === username) return showError('Password cannot be the same as the username.');
    const body = { ...wizard, admin: { full_name, username, password } };
    if (mode === 'local') body.lock = $('#lock').checked;
    busy(btn, async () => {
      const out = await api('POST', '/api/setup', body);
      showCode(out.recovery_code, { title: 'Save your recovery code', sub: `${wizard.company_name} · Step 3 of 3`, step: 3, next: boot, nextLabel: 'Open Rostr', username });
    });
  };
}

// Step 3 (and after a reset): the recovery code is shown once and kept in memory only.
function showCode(code, { title, sub, step, next, nextLabel, username }) {
  showCard(`${logo(title, sub)}${step ? steps(step) : ''}
    <div class="code-box" id="codeBox">${esc(code)}</div>
    <div class="login-actions">
      <button type="button" class="btn btn-outline btn-small" id="copyBtn">📋 Copy</button>
      <button type="button" class="btn btn-outline btn-small" id="saveBtn">💾 Save as file</button>
    </div>
    <div class="notice" style="margin-bottom:20px;">⚠️ Keep this code somewhere safe. It unlocks Rostr if you lose your password.</div>
    <div class="login-form">
      <label class="toggle-label" style="margin-bottom:22px;"><input type="checkbox" id="savedIt"> I saved it</label>
      <button type="button" class="login-btn" id="nextBtn" disabled>${esc(nextLabel)}</button>
    </div>`, title);
  window.onbeforeunload = (e) => { e.preventDefault(); return ''; }; // until "I saved it" is ticked
  $('#copyBtn').onclick = async () => {
    try { await navigator.clipboard.writeText(code); $('#copyBtn').textContent = '✅ Copied'; }
    catch { $('#copyBtn').textContent = 'Select and copy the code'; }
  };
  $('#saveBtn').onclick = () => {
    const text = `Rostr recovery code${me?.company_name || wizard.company_name ? ' for ' + (me?.company_name || wizard.company_name) : ''}\r\n\r\n${code}\r\n\r\n` +
      `Keep this file somewhere safe. On the sign-in screen, choose "Use your recovery code" if you lose your password.\r\n`;
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([text], { type: 'text/plain' }));
    a.download = 'rostr-recovery-code.txt';
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  };
  $('#savedIt').onchange = (e) => {
    $('#nextBtn').disabled = !e.target.checked;
    window.onbeforeunload = e.target.checked ? null : (ev) => { ev.preventDefault(); return ''; };
  };
  $('#nextBtn').onclick = () => { window.onbeforeunload = null; next(username); };
}

async function showSignIn(username = '') {
  if (!me) { try { me = await api('GET', '/api/me'); } catch { me = { company_name: '' }; } }
  const company = me.company_name || '';
  me = null;
  showCard(`${logo('Rostr', company)}${errorBox}
    <form class="login-form" id="f" novalidate>
      <div class="form-group"><label for="loginUsername">Username</label><input type="text" id="loginUsername" placeholder="Enter username" autocomplete="username" autocapitalize="none" spellcheck="false" value="${esc(username)}"></div>
      <div class="form-group"><label for="loginPassword">Password</label><input type="password" id="loginPassword" placeholder="Enter password" autocomplete="current-password"></div>
      <button type="submit" class="login-btn">Sign In</button>
    </form>
    <p class="login-foot">Forgot password? <button type="button" class="link-btn" id="recoverLink">Use your recovery code</button></p>`, 'Sign in');
  if (username) $('#loginPassword').focus();
  $('#recoverLink').onclick = () => showRecover(company);
  const btn = authScreen.querySelector('.login-btn');
  $('#f').onsubmit = (ev) => {
    ev.preventDefault();
    const u = $('#loginUsername').value.trim(), p = $('#loginPassword').value;
    if (!u || !p) return showError('Enter your username and password.');
    busy(btn, async () => { await api('POST', '/api/login', { username: u, password: p }); await boot(); });
  };
}

function showRecover(company) {
  showCard(`${logo('Reset your password', company)}${errorBox}
    <form class="login-form" id="f" novalidate>
      <div class="form-group"><label for="recUser">Manager username</label><input type="text" id="recUser" autocomplete="username" autocapitalize="none" spellcheck="false"></div>
      <div class="form-group"><label for="recCode">Recovery code</label><input type="text" id="recCode" autocomplete="off" autocapitalize="characters" spellcheck="false" placeholder="XXXXX-XXXXX-XXXXX-XXXXX"></div>
      <div class="form-group"><label for="recPass">New password</label><input type="password" id="recPass" maxlength="128" autocomplete="new-password"><small>At least 8 characters.</small></div>
      <button type="submit" class="login-btn">Reset password</button>
    </form>
    <p class="login-foot"><button type="button" class="link-btn" id="backBtn">Back to sign in</button></p>`, 'Reset password');
  $('#backBtn').onclick = () => showSignIn();
  const btn = authScreen.querySelector('.login-btn');
  $('#f').onsubmit = (ev) => {
    ev.preventDefault();
    const username = $('#recUser').value.trim(), recovery_code = $('#recCode').value.trim(), new_password = $('#recPass').value;
    if (!username || !recovery_code) return showError('Enter your username and recovery code.');
    if (new_password.length < 8) return showError('Password must be at least 8 characters.');
    busy(btn, async () => {
      const out = await api('POST', '/api/recover', { username, recovery_code, new_password });
      showCode(out.recovery_code, { title: 'Save your new recovery code', sub: 'Your old code no longer works.', next: showSignIn, nextLabel: 'Sign in', username });
    });
  };
}

// ---------------- shell: header, tabs, router ----------------

// Every tab. Screens without a file in web/screens/ show which step of phase 4 builds them.
const ROUTES = [
  { path: 'dashboard', icon: '📊', label: 'Dashboard', step: '4c' },
  { path: 'employees', icon: '👥', label: 'Employees', step: '4b' },
  { path: 'daily-log', icon: '📝', label: 'Daily log', step: '4c' },
  { path: 'leave', icon: '🌴', label: 'Leave', step: '4c' },
  { path: 'manpower', icon: '📐', label: 'Manpower', step: '4c' },
  { path: 'import', icon: '📥', label: 'Import' },
  { path: 'settings', icon: '⚙️', label: 'Settings' },
];

function showApp() {
  window.onbeforeunload = null;
  authScreen.hidden = true;
  authScreen.innerHTML = '';
  $('#todayLabel').textContent = new Date().toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
  $('#userName').textContent = me.user.full_name;
  $('#userRole').textContent = cap(me.user.role);
  $('#lockBtn').hidden = !me.lock; // with the lock off nobody signs in, so Lock would do nothing
  $('#tabs').innerHTML = ROUTES.map(r => `<a class="tab" href="#/${r.path}" data-path="${r.path}"><span aria-hidden="true">${r.icon}</span> ${r.label}</a>`).join('');
  mainApp.classList.add('active');
  route();
}

// #/settings/fields: the first part picks the tab, the rest (subpath()) is the screen's own.
const subpath = () => location.hash.replace(/^#\/?/, '').split('/').slice(1).join('/');

function route() {
  if (!me) return;
  const path = location.hash.replace(/^#\/?/, '').split('/')[0];
  const r = ROUTES.find(x => x.path === path);
  if (!r) return location.replace('#/dashboard'); // fires hashchange, which routes again
  document.title = `Rostr · ${r.label}`;
  for (const t of document.querySelectorAll('#tabs .tab')) {
    const on = t.dataset.path === r.path;
    t.classList.toggle('active', on);
    if (on) t.setAttribute('aria-current', 'page'); else t.removeAttribute('aria-current');
  }
  const screen = window.Screens && window.Screens[r.path];
  if (screen) return screen.show($('#contentArea')); // web/screens/<path>.js draws itself from the API
  $('#contentArea').innerHTML = `<div class="page-head"><div><h2>${r.icon} ${r.label}</h2><p>${esc(me.company_name || '')}</p></div></div>
    <div class="card stub"><div class="stub-icon" aria-hidden="true">${r.icon}</div><div class="t">${r.label} is on its way</div>
    <div class="s">This screen is built in step ${r.step}.</div></div>`;
}

window.addEventListener('hashchange', route);
$('#refreshBtn').onclick = route;

$('#lockBtn').onclick = async () => {
  try { await api('POST', '/api/logout'); } catch { /* signed out either way */ }
  const username = me?.user?.username || '';
  showSignIn(username);
};

function setDark(dark) {
  document.body.classList.toggle('dark-mode', dark);
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  $('#darkBtn').setAttribute('aria-pressed', dark);
  $('#darkBtn').textContent = dark ? '☀️' : '🌙'; // label stays "Dark mode"; aria-pressed carries the state
}
setDark(document.body.classList.contains('dark-mode'));
$('#darkBtn').onclick = () => {
  const dark = !document.body.classList.contains('dark-mode');
  setDark(dark);
  try { localStorage.setItem('rostr-theme', dark ? 'dark' : 'light'); } catch { /* not saved: still switches for now */ }
};

boot();
