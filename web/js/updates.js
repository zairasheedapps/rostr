'use strict';
// Update notices (docs/UPDATES-SPEC.md, designs 18a-18g). Managers: banner for a new version or "what's new",
// a sheet for a required update and for backup -> download -> check -> install. Others: a slim note when required.
// The Settings > Updates section is drawn by settings.js with settingsHtml/bindSettings from here.

(() => {
  const st = { s: null, poll: null, sheet: null, reveal: null };
  const busy = (p) => ['backup', 'downloading', 'verifying'].includes(p);
  const mb = (n) => (n / 1048576).toFixed(1);
  const notesHtml = (notes) => (notes && notes.length ? `<ul class="upd-notes">${notes.map(n => `<li>${esc(n)}</li>`).join('')}</ul>` : '');
  const fail = (e) => toast(e.message, 'error');

  async function refresh() {
    if (!me || !me.user) return;
    try { st.s = await api('GET', '/api/updates'); } catch { return; } // never in the way
    draw();
  }

  function act(path, body) {
    return api('POST', path, body).then((s) => { if (s && 'current' in s) st.s = s; draw(); return s; }).catch(fail);
  }

  // ---- banner (top of the content area, above every screen) ----

  function bar() {
    let b = document.getElementById('updateBar');
    if (!b) { b = document.createElement('div'); b.id = 'updateBar'; $('#contentArea').before(b); }
    return b;
  }

  function banner(icon, title, body, acts) {
    return `<div class="upd-banner" role="status"><div class="upd-ico" aria-hidden="true">${icon}</div>
      <div class="grow"><h3>${title}</h3>${body}</div><div class="upd-acts">${acts}</div></div>`;
  }

  function drawBanner() {
    const s = st.s, b = bar();
    if (!s) { b.innerHTML = ''; return; }
    if (!('current' in s)) { // supervisors and viewers
      b.innerHTML = s.required ? `<div class="upd-slim" role="status"><span aria-hidden="true">⚠️</span> Rostr needs an update. Ask a manager.</div>` : '';
      return;
    }
    const L = s.latest;
    if (s.whats_new) {
      b.innerHTML = banner('✨', `Rostr was updated to ${esc(s.whats_new.version)}`, `${s.whats_new.notes.length ? '<div class="s">What\'s new:</div>' : ''}${notesHtml(s.whats_new.notes)}`,
        '<button type="button" class="btn btn-ghost" data-upd="gotit">Got it</button>');
    } else if (L && s.available && !s.later && !s.required && s.download.phase === 'idle') {
      const hosted = s.mode === 'hosted', store = s.store, managed = hosted || store;
      b.innerHTML = banner('✨', `Rostr ${esc(L.version)} is ready`,
        `<div class="s">You have ${esc(s.current)}. ${L.notes.length ? 'What\'s new:' : ''}</div>${notesHtml(L.notes)}
         <div class="upd-foot">${store ? 'The Microsoft Store installs it.' : hosted ? 'Whoever runs your Rostr server installs it.' : 'Rostr saves a backup of your data before it updates.'}</div>`,
        `<button type="button" class="btn btn-ghost" data-upd="later">Later</button>${managed
          ? (L.page ? `<a class="btn" href="${esc(L.page)}" target="_blank" rel="noopener noreferrer">Release notes</a>` : '')
          : '<button type="button" class="btn" data-upd="update">Update</button>'}`);
    } else b.innerHTML = '';
    b.querySelectorAll('[data-upd]').forEach(x => x.onclick = () => go(x.dataset.upd));
  }

  // ---- sheet (required update and the download steps) ----

  function closeSheet() {
    if (!st.sheet) return;
    const back = st.sheet.back;
    st.sheet.el.remove(); st.sheet = null;
    if (back && back.isConnected) back.focus();
  }

  function openSheet(title, body, foot, closable) {
    const html = `<div class="modal-content upd-sheet"><div class="modal-header"><h2 id="updT">${title}</h2>${closable ? '<button type="button" class="modal-close-btn" data-upd="close" aria-label="Close">✕</button>' : ''}</div>
      <div class="dlg-body">${body}</div><div class="modal-footer">${foot}</div></div>`;
    if (!st.sheet) {
      const el = document.createElement('div');
      el.className = 'modal active'; el.setAttribute('role', 'dialog'); el.setAttribute('aria-modal', 'true'); el.setAttribute('aria-labelledby', 'updT');
      el.addEventListener('keydown', (ev) => { if (ev.key === 'Escape') { ev.preventDefault(); ev.stopPropagation(); if (st.sheet && st.sheet.closable) go('close'); } });
      document.body.append(el);
      st.sheet = { el, back: document.activeElement };
    }
    const key = title + foot;
    st.sheet.closable = closable;
    if (st.sheet.key !== key) { // same step: only the text changes, focus stays put
      st.sheet.el.innerHTML = html;
      st.sheet.key = key;
      const f = st.sheet.el.querySelector('.modal-footer .btn:last-child') || st.sheet.el.querySelector('[data-upd]');
      if (f) f.focus();
    } else {
      st.sheet.el.querySelector('.dlg-body').innerHTML = body;
    }
    st.sheet.el.querySelectorAll('[data-upd]').forEach(x => x.onclick = () => go(x.dataset.upd));
  }

  const step = (cls, dot, text, sub = '') => `<li class="${cls}"><span class="dot" aria-hidden="true">${dot}</span><div class="grow">${text}${sub ? `<small>${sub}</small>` : ''}</div></li>`;

  function drawSheet() {
    const s = st.s;
    if (!s || !('current' in s)) return closeSheet();
    const d = s.download, L = s.latest;
    if (st.reveal) {
      return openSheet('Install the update', `<p>Close Rostr, then run this file to install ${esc(d.version || '')}:</p><p class="upd-path">${esc(st.reveal)}</p>
        <div class="upd-foot">Your data stays where it is. The backup ${esc(d.backup || '')} is in your Backups folder.</div>`,
        '<button type="button" class="btn" data-upd="close">Done</button>', true);
    }
    const backupStep = d.backup ? step('done', '✓', 'Backup saved', `${esc(d.backup)} in your Backups folder`) : step(d.phase === 'backup' ? 'now' : 'todo', d.phase === 'backup' ? '…' : '', 'Saving a backup');
    if (busy(d.phase)) {
      const dl = d.phase === 'downloading';
      const pct = d.total ? Math.min(100, Math.round(d.received / d.total * 100)) : 0;
      return openSheet(`Updating to ${esc(d.version)}`, `<ul class="upd-steps">${backupStep}
        ${step(dl ? 'now' : d.phase === 'verifying' ? 'done' : 'todo', dl ? '↓' : d.phase === 'verifying' ? '✓' : '', 'Downloading',
          dl ? `${mb(d.received)} of ${mb(d.total)} MB<div class="upd-bar" role="progressbar" aria-label="Download" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${pct}"><span style="width:${pct}%"></span></div>` : '')}
        ${step(d.phase === 'verifying' ? 'now' : 'todo', d.phase === 'verifying' ? '…' : '', 'Checking the download')}
        ${step('todo', '', 'Ready to install')}</ul>
        <div class="upd-foot">You can keep working. Nothing changes until you choose to restart.</div>`,
        '<button type="button" class="btn btn-ghost" data-upd="cancel">Cancel</button>', false);
    }
    if (d.phase === 'ready' && !st.readyLater) {
      const self = s.can_self_install, later = !s.required || s.required_closable;
      return openSheet(`Rostr ${esc(d.version)} is ready to install`, `<ul class="upd-steps">${backupStep}
        ${step('done', '✓', 'Downloaded', `${mb(d.total)} MB from the Rostr release page`)}
        ${step('done', '✓', 'File checked', 'Complete and matches the release fingerprint')}</ul>
        ${self ? `<p>Rostr will close, install ${esc(d.version)} and open again in a few seconds.</p><div class="upd-foot">Your current version is kept, so you can go back if something is wrong.</div>`
          : `<p>Rostr can't replace itself here, so it will show you the file to run.</p>`}`,
        `${later ? '<button type="button" class="btn btn-ghost" data-upd="close">Later</button>' : ''}<button type="button" class="btn" data-upd="install">${self ? 'Restart and install' : 'Show the file'}</button>`, later);
    }
    if (d.phase === 'error' && !st.errorClosed) {
      return openSheet('The update didn\'t finish', `<ul class="upd-steps">${d.backup ? backupStep : ''}
        ${step('bad', '!', d.check_failed ? 'File check failed' : 'Update stopped', esc(d.error))}</ul>
        <p><b>Nothing was installed.</b> Your data and Rostr ${esc(s.current)} are fine.${d.check_failed ? ' This can happen when a download is cut short.' : ''}</p>`,
        `<button type="button" class="btn btn-ghost" data-upd="close">Later</button><button type="button" class="btn" data-upd="update">Try again</button>`, true);
    }
    if (s.required && L && !s.required_closed) {
      const hosted = s.mode === 'hosted', store = s.store, managed = hosted || store;
      const escape = s.required_closable;
      return openSheet('Update needed', `<div class="upd-why"><b>Why:</b> ${esc(L.required_reason || `Rostr ${s.current} is no longer safe to use. Rostr ${L.version} fixes it.`)}</div>
        <p>${store ? 'Updates come from the Microsoft Store.' : hosted ? 'Ask whoever runs your Rostr server to update it.' : 'Update now to keep using Rostr. It takes about a minute, and your data stays on this PC.'}</p>
        ${L.notes.length ? `<div class="s upd-also">Also in ${esc(L.version)}</div>${notesHtml(L.notes)}` : ''}
        ${managed ? '' : '<div class="upd-foot">Rostr saves a backup of your data first.</div>'}`,
        `${escape ? '<button type="button" class="btn btn-ghost" data-upd="close-required">Close</button>' : ''}${escape && L.page ? `<a class="btn btn-ghost" href="${esc(L.page)}" target="_blank" rel="noopener noreferrer">Open release page</a>` : ''}${managed ? '' : '<button type="button" class="btn" data-upd="update">Back up and update</button>'}`, escape);
    }
    closeSheet();
  }

  function draw() {
    if (!me || !me.user || !st.s) return;
    drawBanner();
    drawSheet();
    const want = 'current' in st.s && busy(st.s.download.phase);
    if (want && !st.poll) st.poll = setInterval(refresh, 1000);
    if (!want && st.poll) { clearInterval(st.poll); st.poll = null; }
  }

  async function go(what) {
    const s = st.s;
    if (what === 'gotit') return act('/api/updates/dismiss', { what: 'whats_new' });
    if (what === 'later') return act('/api/updates/dismiss', { what: 'later' });
    if (what === 'close-required') return act('/api/updates/dismiss', { what: 'required' });
    if (what === 'update') {
      st.errorClosed = false; st.readyLater = false;
      if (s && s.download.phase === 'ready') return draw(); // already downloaded and checked: show the install sheet again
      return act('/api/updates/download');
    }
    if (what === 'cancel') return act('/api/updates/cancel');
    if (what === 'close') { // only offered on sheets that may close
      st.reveal = null;
      if (s && s.download.phase === 'ready') st.readyLater = true;
      if (s && s.download.phase === 'error') st.errorClosed = true;
      closeSheet(); return draw();
    }
    if (what === 'install') {
      try {
        const r = await api('POST', '/api/updates/install');
        if (r.reveal) { st.reveal = r.reveal; return draw(); }
        openSheet('Restarting Rostr…', '<p>Rostr is installing the update and will open again in a few seconds. You can close this window.</p>', '', false);
        setTimeout(() => location.reload(), 8000);
      } catch (e) { fail(e); }
    }
  }

  // ---- Settings > Updates ----

  const when = (iso) => {
    if (!iso) return 'not yet';
    const d = new Date(iso), t = d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
    return d.toDateString() === new Date().toDateString() ? `today at ${t}` : `${d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })} at ${t}`;
  };

  function settingsHtml(s) {
    const L = s.latest;
    if (s.store) { // the Store installs and updates the app; nothing here to change
      return `<div id="updSettings"><div class="ss-section-title"><span aria-hidden="true">🔄</span> Updates</div>
        <p class="ss-section-sub">The Microsoft Store keeps Rostr up to date.</p>
        <div class="ss-row"><div class="grow"><div class="ss-name">Rostr ${esc(s.current)}</div><div class="s">Updates are installed by the Microsoft Store.</div></div></div></div>`;
    }
    const status = s.last_error ? `Couldn't check: ${esc(s.last_error)} · last checked ${when(s.checked_at)}`
      : `${L && s.available ? `Rostr ${esc(L.version)} is available` : 'You have the newest version'} · checked ${when(s.checked_at)}`;
    const canUpdate = L && (s.available || s.required) && s.mode === 'local';
    return `<div id="updSettings"><div class="ss-section-title"><span aria-hidden="true">🔄</span> Updates</div>
      <p class="ss-section-sub">Rostr looks for a newer version when it starts and once a day.</p>
      <div class="ss-row"><div class="grow"><div class="ss-name">Rostr ${esc(s.current)}</div><div class="s" id="updStatus">${status}</div></div>
        <div class="ss-acts"><button type="button" class="ss-btn ss-btn-ghost ss-btn-sm" id="updCheck">Check now</button>${canUpdate ? `<button type="button" class="ss-btn ss-btn-primary ss-btn-sm" id="updGo">${s.download.phase === 'ready' ? 'Install' : 'Update to'} ${esc(L.version)}</button>` : ''}</div></div>
      <div class="ss-row"><div class="grow"><label class="toggle-label"><input type="checkbox" id="updAuto"${s.auto ? ' checked' : ''}> Check for updates automatically</label>
        <div class="s upd-sub">Sends only the Rostr version number. Nothing about your company or employees.</div></div></div>
      <div class="ss-row"><div class="grow"><label class="ss-label" for="updFeed">Update feed</label>
        <div class="upd-feed"><input class="ss-input" id="updFeed" type="url" maxlength="500" value="${esc(s.feed_url)}" spellcheck="false"><button type="button" class="ss-btn ss-btn-ghost ss-btn-sm" id="updFeedSave">Save</button></div>
        <div class="s upd-sub">Change this only if your IT team hosts its own copy of Rostr releases.</div></div></div></div>`;
  }

  function bindSettings(el) {
    if (st.s && st.s.store) return; // the Store section has no controls
    const redraw = (s) => { st.s = s; const sec = $('#updSettings', el); if (sec) { sec.outerHTML = settingsHtml(s); bindSettings(el); } draw(); };
    $('#updCheck', el).onclick = async (ev) => { ev.target.disabled = true; ev.target.textContent = 'Checking…'; try { redraw(await api('POST', '/api/updates/check')); } catch (e) { fail(e); redraw(st.s); } };
    const goBtn = $('#updGo', el); if (goBtn) goBtn.onclick = () => go('update');
    $('#updAuto', el).onchange = async (ev) => { try { redraw(await api('PUT', '/api/settings/updates', { auto: ev.target.checked })); toast(ev.target.checked ? 'Update checks on' : 'Update checks off'); } catch (e) { fail(e); ev.target.checked = !ev.target.checked; } };
    $('#updFeedSave', el).onclick = async () => { try { redraw(await api('PUT', '/api/settings/updates', { feed_url: $('#updFeed', el).value.trim() })); toast('Update feed saved'); } catch (e) { fail(e); } };
  }

  // Draw after the shell appears and on every screen change; look again every 30 minutes.
  const shown = showApp;
  showApp = function () { shown(); refresh(); }; // eslint-disable-line no-global-assign
  window.addEventListener('hashchange', () => { if (st.s) drawBanner(); });
  setInterval(refresh, 30 * 60e3);

  window.Updates = { refresh, settingsHtml: (s) => { st.s = s; return settingsHtml(s); }, bindSettings };
})();
