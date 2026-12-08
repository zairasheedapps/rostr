'use strict';
// Dashboard (4c): Needs attention, the hero card (people working, seats filled), the staffing board
// (one square per seat, by site), who is away now, open seats, and the attendance tiles.
// Data: /api/dashboard, /api/manpower, /api/leaves/returning, plus the day's log, open slots and today's leave.
// Not built here (no data yet): date-field reminders (step 4d) and a cross-employee "recent moves" feed.

(() => {
  const st = { el: null, date: null, d: null };
  const SEAT_CAP = 400; // shortcut: a site draws at most this many squares; switch to a bar if sites get bigger

  async function load(date) {
    const q = `date=${date}`;
    const [dash, mp, returning, log, slots, away, sites] = await Promise.all([
      api('GET', `/api/dashboard?${q}`), api('GET', `/api/manpower?${q}`), api('GET', '/api/leaves/returning?days=7'),
      api('GET', `/api/daily-log?${q}`), api('GET', '/api/employees/open-slots'),
      api('GET', `/api/leaves?from=${date}&to=${date}&status=approved`), api('GET', '/api/sites?size=500&sort=name'),
    ]);
    st.date = dash.date;
    st.d = { dash, mp, returning, log, slots, away, sites: sites.items };
  }

  const siteName = (id) => (st.d.sites.find(s => s.id === id) || {}).name || 'No site';
  const daysFrom = (a, b) => Math.round((dateOf(b) - dateOf(a)) / 864e5);
  const short = (d) => fmtDate(d, { day: 'numeric', month: 'short' });
  const names = (list, n = 3) => list.slice(0, n).join(', ') + (list.length > n ? `, +${list.length - n}` : '');

  function attention() {
    const { dash, log, slots, returning } = st.d;
    const today = todayIso();
    const items = [];
    const isToday = st.date === today;
    const when = isToday ? 'today' : `on ${short(st.date)}`;

    // 1. sites with employees not marked on the day (only on a working day)
    if (!log.off) {
      const bySite = new Map();
      for (const r of log.rows) {
        if (r.state !== 'unmarked') continue;
        bySite.set(r.employee.site_id, (bySite.get(r.employee.site_id) || 0) + 1);
      }
      const all = (id) => log.rows.filter(r => r.employee.site_id === id && r.state !== 'leave').length;
      const sites = [...bySite].sort((a, b) => b[1] - a[1]);
      const marked = log.rows.some(r => r.state === 'present' || r.state === 'absent');
      if (sites.length > 1 && !marked) {
        items.push({ ico: '📝', t: `The daily log has not been marked ${when}`, s: `${plural(dash.unmarked, 'employee')} at ${plural(sites.length, 'site')}`,
          act: 'Mark now', href: '#/daily-log', date: st.date, primary: true });
      } else {
        for (const [id, n] of sites.slice(0, 3)) {
          items.push({ ico: '📝', t: n === all(id) ? `${siteName(id)} has not been marked ${when}` : `${siteName(id)}: ${plural(n, 'employee')} not marked ${when}`,
            s: `${plural(all(id), 'employee')} working there`, act: 'Mark now', href: '#/daily-log', date: st.date, primary: true });
        }
        if (sites.length > 3) items.push({ ico: '📝', t: `${plural(sites.length - 3, 'more site')} not fully marked ${when}`, s: `${plural(dash.unmarked, 'employee')} not marked in all`, act: 'Open log', href: '#/daily-log', date: st.date });
      }
    }
    // 2. open seats, longest first
    const open = [...slots].sort((a, b) => b.days_vacant - a.days_vacant);
    for (const o of open.slice(0, 2)) {
      items.push({ ico: '🪑', t: `${o.position || 'A'} seat at ${siteName(o.site_id)} open ${plural(o.days_vacant, 'day')}`,
        s: o.last_working_date ? `Since ${o.employee.name} left on ${short(o.last_working_date)}` : `Since ${o.employee.name} left`, act: 'See manpower', href: '#/manpower' });
    }
    if (open.length > 2) items.push({ ico: '🪑', t: `${open.length - 2} more open seats`, s: `${dash.open_slots.older_than_30} open for more than 30 days`, act: 'See manpower', href: '#/manpower' });
    // 3. coming back from leave
    const tomorrow = addDaysIso(today, 1);
    const back = returning.filter(l => l.return_date === tomorrow);
    const week = returning.filter(l => l.return_date > tomorrow);
    if (back.length) items.push({ ico: '🌴', t: `${plural(back.length, 'person', 'people')} ${back.length === 1 ? 'comes' : 'come'} back from leave tomorrow`, s: names(back.map(l => l.employee_name)), act: 'View', href: '#/leave' });
    if (week.length) items.push({ ico: '🌴', t: `${plural(week.length, 'person', 'people')} ${week.length === 1 ? 'comes' : 'come'} back from leave this week`,
      s: names(week.map(l => `${l.employee_name} (${short(l.return_date)})`)), act: 'View', href: '#/leave' });
    return items;
  }

  function render() {
    const el = st.el;
    if (!el || !el.isConnected) return;
    const { dash, mp, log, slots, away } = st.d;
    const t = mp.total;
    const today = todayIso();
    const isToday = st.date === today;
    const items = attention();
    const working = mp.site_totals.filter(s => s.roster > 0).length;
    const filled = t.required - t.shortage;
    const people = dash.present || dash.expected;
    const sentence = log.off ? `${isToday ? 'Today' : short(st.date)} is ${log.holiday_name ? 'a holiday: ' + log.holiday_name : 'a weekly day off'}. ${plural(t.roster, 'person', 'people')} hold a seat across ${plural(working, 'site')}.`
      : `${plural(people, 'person', 'people')} ${dash.present ? 'are marked present' : (people === 1 ? 'is working' : 'are working')} across ${plural(working, 'site')} ${isToday ? 'today' : 'on ' + short(st.date)}.`
      + (log.off ? '' : t.required ? (t.shortage ? ` ${plural(t.shortage, 'seat')} ${t.shortage === 1 ? 'is' : 'are'} still open.` : ' Every seat is filled.') : '');
    const empOf = new Map(log.rows.map(r => [r.employee.id, r.employee]));
    const pct = (n) => (dash.expected ? `${Math.round((n / dash.expected) * 1000) / 10}% of employees` : '');

    el.innerHTML = `
      <div class="dash-topbar">
        <div><h2><span aria-hidden="true">📊</span> ${esc(fmtDate(st.date, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }))}</h2>
          <div class="s">${isToday ? 'Live view' : 'Looking back'} · ${plural(st.d.sites.length, 'site')} · ${plural(dash.total, 'employee')}</div></div>
        <div class="dash-actions">
          <label class="dash-date-box"><span><span aria-hidden="true">📅</span> Date:</span><input type="date" id="dashDate" value="${esc(st.date)}" max="${today}"></label>
          ${canWrite() ? `<a class="btn" href="#/daily-log" data-logdate="${esc(st.date)}"><span aria-hidden="true">✅</span> Mark ${isToday ? 'today' : 'this day'}</a>` : ''}
        </div>
      </div>
      <section class="dx-card dash-attn" aria-labelledby="attnTitle">
        <div class="emp-row" style="margin-bottom:14px"><h3 id="attnTitle"><span aria-hidden="true">🔔</span> Needs attention</h3>${items.length ? `<span class="pill count">${items.length}</span>` : ''}<span class="s" style="margin-left:auto">Clears itself when fixed</span></div>
        ${items.length ? items.map(i => `<div class="wrow ux-attn"><span class="ico" aria-hidden="true">${i.ico}</span><div class="grow"><div class="t">${esc(i.t)}</div><div class="s">${esc(i.s)}</div></div>
          <a class="btn btn-small${i.primary ? '' : ' btn-outline'}" href="${i.href}"${i.date ? ` data-logdate="${esc(i.date)}"` : ''}>${esc(i.act)}</a></div>`).join('')
          : '<div class="wrow ux-attn"><span class="ico" aria-hidden="true">✅</span><div class="grow"><div class="t">Nothing needs you right now</div><div class="s">The daily log is marked and every seat is covered.</div></div></div>'}
      </section>
      <section class="dx-hero" aria-label="Today in numbers">
        <div><p class="dx-sentence">${esc(sentence)}</p>
          <div class="dx-cta"><a class="dx-btn dx-btn--solid" href="#/manpower">Open manpower</a><a class="dx-btn" href="#/employees">View employees</a></div></div>
        <div class="dx-ledger">
          ${t.required ? `<div class="dx-fig"><b>${filled}<small>/${t.required}</small></b><span>seats filled</span></div>
          <div class="dx-fig dx-fig--open"><b>${t.shortage}</b><span>open</span></div>
          <div class="dx-fig"><b>${t.excess}</b><span>above the plan</span></div>`
          : `<div class="dx-fig"><b>${t.roster}</b><span>people in a seat</span></div><div class="dx-fig"><b>—</b><span>no seats set yet</span></div>`}
          <div class="dx-fig"><b>${dash.on_leave}</b><span>on leave</span></div>
        </div>
      </section>
      <div class="dx-grid">
        <section class="dx-card" aria-labelledby="boardTitle">
          <div class="dx-card-head"><h3 id="boardTitle">Staffing board</h3>
            <div class="dx-legend" aria-hidden="true"><span><i class="dx-s in"></i>filled</span><span><i class="dx-s lv"></i>on leave</span><span><i class="dx-s op"></i>open</span></div></div>
          <div class="dx-note">One square per seat, by site.</div>
          ${mp.site_totals.length ? mp.site_totals.map(s => boardSite(s)).join('') : '<p class="s" style="margin-top:12px">No sites with seats or employees yet.</p>'}
        </section>
        <div class="dx-rail">
          <section class="dx-card" aria-labelledby="awayTitle"><h3 id="awayTitle">Away ${isToday ? 'now' : 'that day'}</h3>
            ${away.length ? away.slice(0, 6).map(l => {
              const e = empOf.get(l.employee_id) || {};
              const back = addDaysIso(l.to_date, 1);
              const inDays = daysFrom(today, back);
              return `<div class="dx-row"><span class="dx-ava" aria-hidden="true">${esc(initials(l.employee_name))}</span><span class="dx-row-main"><b>${esc(l.employee_name)}</b><span>${esc(e.id ? [siteName(e.site_id), e.position].filter(Boolean).join(' · ') : l.type + ' leave')}</span></span>
                <span class="dx-when${inDays > 0 && inDays <= 3 ? ' dx-when--soon' : ''}">${inDays === 1 ? 'back tomorrow' : `back ${esc(short(back))}${inDays > 1 && inDays <= 3 ? ` (in ${inDays} days)` : ''}`}</span></div>`;
            }).join('') + (away.length > 6 ? `<p class="s" style="margin-top:8px"><a href="#/leave">+${away.length - 6} more on the Leave screen</a></p>` : '')
            : '<p class="s" style="margin-top:8px">Nobody is on leave.</p>'}
          </section>
          <section class="dx-card" aria-labelledby="slotTitle"><h3 id="slotTitle">Open seats</h3>
            ${slots.length ? [...slots].sort((a, b) => b.days_vacant - a.days_vacant).slice(0, 5).map(o => `<div class="dx-row"><span class="dx-ava dx-ava--mv" aria-hidden="true">🪑</span>
              <span class="dx-row-main"><b>${esc(o.position || 'No position')}</b><span>${esc(siteName(o.site_id))} · was ${esc(o.employee.name)}</span></span><span class="dx-when">${plural(o.days_vacant, 'day')}</span></div>`).join('')
            : '<p class="s" style="margin-top:8px">No open seats: everyone who left has been replaced.</p>'}
          </section>
        </div>
      </div>
      <details class="dx-att" open>
        <summary><span>Attendance</span><span class="dx-att-sum">${dash.present} present · ${dash.absent} absent · ${dash.on_leave} on leave</span></summary>
        <div class="stats-grid">
          <a class="tile dst-green" href="#/daily-log" data-logdate="${esc(st.date)}"><div class="n">${dash.present}</div><div class="l"><span aria-hidden="true">✅</span> Present</div><div class="s">${pct(dash.present)}</div></a>
          <a class="tile dst-red" href="#/daily-log" data-logdate="${esc(st.date)}"><div class="n">${dash.absent}</div><div class="l"><span aria-hidden="true">❌</span> Absent</div><div class="s">${pct(dash.absent)}</div></a>
          <a class="tile dst-amber" href="#/leave"><div class="n">${dash.on_leave}</div><div class="l"><span aria-hidden="true">🌴</span> On leave</div><div class="s">${dash.returning_soon} returning within 7 days</div></a>
          <a class="tile dst-gray" href="#/daily-log" data-logdate="${esc(st.date)}"><div class="n">${dash.unmarked}</div><div class="l"><span aria-hidden="true">⬜</span> Not marked</div><div class="s">${log.off ? 'Day off' : dash.unmarked ? 'Daily log still open' : 'All marked'}</div></a>
          <a class="tile dst-purple" href="#/employees"><div class="n">${dash.total}</div><div class="l"><span aria-hidden="true">👥</span> Total</div><div class="s">${plural(st.d.sites.length, 'site')}</div></a>
        </div>
      </details>`;
    bind();
  }

  function boardSite(s) {
    const rows = st.d.mp.rows.filter(r => r.site_id === s.site_id);
    if (!s.required) {
      return `<div class="dx-proj"><div class="dx-proj-head"><span class="dx-proj-name">${esc(s.site)}</span><span class="dx-proj-count"><b>${s.roster}</b> ${s.roster === 1 ? 'person' : 'people'} · no seats set</span></div>
        <div class="dx-gaps">Set the seats this site needs on the Manpower screen.</div></div>`;
    }
    const filled = s.required - s.shortage;
    const lv = Math.min(rows.reduce((n, r) => n + Math.min(r.on_leave, r.required - r.shortage), 0), filled);
    const sq = (cls, n) => `<i class="dx-s ${cls}"></i>`.repeat(Math.max(0, n));
    let inSeat = filled - lv, onLeave = lv, open = s.shortage;
    const scale = s.required > SEAT_CAP ? SEAT_CAP / s.required : 1;
    if (scale < 1) { inSeat = Math.round(inSeat * scale); onLeave = Math.round(onLeave * scale); open = Math.round(open * scale); }
    const gaps = rows.filter(r => r.shortage);
    return `<div class="dx-proj"><div class="dx-proj-head"><span class="dx-proj-name">${esc(s.site)}</span><span class="dx-proj-count"><b>${filled}</b> of ${s.required} filled · ${Math.round((filled / s.required) * 100)}%</span></div>
      <div class="dx-seats" role="img" aria-label="${esc(s.site)}: ${filled - lv} in a seat, ${lv} on leave, ${s.shortage} open${s.excess ? `, ${s.excess} above the plan` : ''}">${sq('in', inSeat)}${sq('lv', onLeave)}${sq('op', open)}${s.excess ? `<span class="dx-above">+${s.excess} above plan</span>` : ''}</div>
      ${gaps.length ? `<div class="dx-gaps">Open: ${gaps.map(r => `${esc(r.position)} <b>${r.shortage}</b>`).join(' · ')}</div>` : '<div class="dx-gaps dx-gaps--ok">Fully staffed</div>'}
    </div>`;
  }

  function bind() {
    const el = st.el;
    $('#dashDate', el).onchange = async (ev) => {
      const v = ev.target.value && ev.target.value <= todayIso() ? ev.target.value : todayIso();
      await loadInto(el, () => load(v), render);
    };
    // Links to the daily log open it on the day shown here.
    for (const a of el.querySelectorAll('[data-logdate]')) a.onclick = () => { window.Screens['daily-log'].openOn = a.dataset.logdate; };
  }

  window.Screens = window.Screens || {};
  window.Screens.dashboard = {
    async show(el) {
      st.el = el;
      if (!st.d) el.innerHTML = '<p class="s">Loading the dashboard…</p>';
      await loadInto(el, () => load(st.date || todayIso()), render);
    },
  };
})();
