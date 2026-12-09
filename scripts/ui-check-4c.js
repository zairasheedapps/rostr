'use strict';
// Phase 4c UI check: Dashboard, Daily log, Leave and Manpower on a temp data dir with fake Northwind data, in headless,
// muted Chromium. Clicks through each screen, checks it in code and through the API, and saves light + dark PNGs at 2x
// (full page) to docs/shots/4c-*.png. Ends with a supervisor and a viewer signing in, to check what they may not do.
// Run: node scripts/ui-check-4c.js. Not part of `npm test` (needs Playwright, which is global on the dev PC).
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rostr-ui4c-'));
process.env.ROSTR_DATA = tmp;
const { start } = require('../server/main');
const OUT = path.join(__dirname, '..', 'docs', 'shots');
fs.mkdirSync(OUT, { recursive: true });
const KILL_MOTION = '*,*::before,*::after{transition:none!important;animation:none!important}';
const PASSWORD = 'northwind-demo-1';
const problems = [];
let port;

function api(method, url, body) {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? undefined : JSON.stringify(body);
    const req = http.request({ host: '127.0.0.1', port, method, path: url, agent: false, headers: data ? { 'content-type': 'application/json' } : {} }, (res) => {
      let t = ''; res.on('data', c => (t += c));
      res.on('end', () => {
        const json = t ? JSON.parse(t) : null;
        if (res.statusCode >= 400) reject(new Error(`${method} ${url} -> ${res.statusCode} ${t}`)); else resolve(json);
      });
    });
    req.on('error', reject); req.end(data);
  });
}

const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const addDays = (n) => { const d = new Date(); d.setDate(d.getDate() + n); return iso(d); };
const TODAY = addDays(0), YESTERDAY = addDays(-1);

// The 4b Northwind data, plus seats per site and position, leave around this week and yesterday's log.
async function seed() {
  const offDay = (new Date().getDay() + 3) % 7; // never today or yesterday, so both are working days
  await api('POST', '/api/setup', { company_name: 'Northwind Builders', weekly_off_days: [offDay],
    admin: { full_name: 'Sara Khan', username: 'sara.khan', password: PASSWORD }, lock: false });
  const sites = {};
  for (const name of ['Harbor Tower', 'Riverside Mall', 'Airport Cargo', 'Depot North']) sites[name] = (await api('POST', '/api/sites', { name })).id;
  const pos = ['Electrician', 'Mason', 'Driver', 'Supervisor', 'Security', 'Helper'];
  for (const value of pos) await api('POST', '/api/lists/positions', { value });
  const training = await api('POST', '/api/statuses', { label: 'On training', group: 'working', color: '#0369A1' });
  const first = ['Maria', 'Elena', 'Daniel', 'Lucas', 'Priya', 'Tom', 'Aisha', 'Kenji', 'Sofia', 'Omar', 'Grace', 'Ivan', 'Nora', 'Pedro', 'Hana', 'Samuel'];
  const last = ['Lopez', 'Petrova', 'Okafor', 'Silva', 'Nair', 'Becker', 'Mensah', 'Tanaka', 'Rossi', 'Haddad', 'Kim', 'Novak', 'Berg', 'Costa', 'Sato', 'Adeyemi'];
  const siteNames = Object.keys(sites);
  const statusFor = (i) => (i % 13 === 5 ? 'inactive' : i % 11 === 7 ? 'resigned' : i % 17 === 9 ? 'offboarded' : i % 9 === 4 ? training.value : 'active');
  const ids = {};
  for (let i = 0; i < 48; i++) {
    const name = i === 47 ? 'Maximilian Alexander Constantine Bartholomew-Okonkwo-Fitzgerald' : `${first[i % 16]} ${last[(i + Math.floor(i / 16) * 3) % 16]}`;
    const e = await api('POST', '/api/employees', {
      staff_id: `NW-${1001 + i}`, name, status: statusFor(i), site_id: sites[siteNames[i % 4]], position: pos[i % 6],
      joining_date: `202${2 + (i % 4)}-${String(1 + (i % 12)).padStart(2, '0')}-${String(1 + (i % 27)).padStart(2, '0')}`,
      last_working_date: statusFor(i) === 'offboarded' || statusFor(i) === 'resigned' ? addDays(-10 - i) : null,
    });
    ids[name] = e.id;
  }
  const long = 'Maximilian Alexander Constantine Bartholomew-Okonkwo-Fitzgerald';
  await api('POST', '/api/leaves', { employee_id: ids['Daniel Okafor'], type: 'Annual', from_date: addDays(0), to_date: addDays(4) });
  await api('POST', '/api/leaves', { employee_id: ids['Maria Lopez'], type: 'Annual', from_date: addDays(-1), to_date: addDays(2) });
  await api('POST', '/api/leaves', { employee_id: ids['Tom Becker'], type: 'Sick', from_date: addDays(-1), to_date: addDays(0), reason: 'Flu' });
  await api('POST', '/api/leaves', { employee_id: ids[long], type: 'Annual', from_date: addDays(1), to_date: addDays(3) });
  await api('POST', '/api/leaves', { employee_id: ids['Priya Nair'], type: 'Unpaid', from_date: addDays(12), to_date: addDays(16) });

  // Seats: around the real roster, so some positions are short, some exact, some above the plan.
  const mp = await api('GET', '/api/manpower');
  let k = 0;
  for (const s of siteNames) for (const p of pos) {
    const row = mp.rows.find(r => r.site_id === sites[s] && r.position === p);
    const required = Math.max(0, (row ? row.roster : 0) + [2, 0, -1, 1, 0][k++ % 5]);
    if (required) await api('POST', '/api/requirements', { site_id: sites[s], position: p, required });
  }
  // Yesterday: two absent (one is the long name), everyone else present.
  const ylog = await api('GET', `/api/daily-log?date=${YESTERDAY}`);
  const yAbsent = [ids[long], ylog.rows.find(r => r.state === 'unmarked' && r.employee.name !== long).employee.id];
  await api('POST', '/api/daily-log', { date: YESTERDAY, absent: [{ employee_id: yAbsent[0], remark: 'Bus strike' }, { employee_id: yAbsent[1] }], present_rest: true });
  return { sites, ids, long, yAbsent };
}

async function setupPage(context, base) {
  const page = await context.newPage();
  page.on('request', r => { const h = new URL(r.url()).host; if (h !== base.host) problems.push(`request to another host: ${r.url()}`); });
  page.on('console', m => { if (m.type() === 'error' && !/status of 40[09]/.test(m.text())) problems.push(`console error: ${m.text()}`); });
  page.on('pageerror', e => problems.push(`page error: ${e.message}`));
  page.on('dialog', d => { problems.push(`unexpected dialog: ${d.message()}`); d.dismiss(); });
  await page.addInitScript(css => addEventListener('DOMContentLoaded', () => {
    const s = document.createElement('style'); s.textContent = css; document.head.append(s);
  }), KILL_MOTION);
  page.setDefaultTimeout(10000);
  return page;
}

const CUT = ['.dl-stat span', '.dl-seg button', '.kc-seg button', '.ux-week .t', '.ux-bar', '.dx-row-main b', '.dx-row-main span', '.dx-proj-name', '.dx-gaps',
  '.lv-gn', '.lv-item .t', '.lv-item .s', '.lv-type', '.lv-state', '.mp-table th', '.mp-table td', '.mp-head h3', '.wrow .t', '.wrow .s', '.tile .s', '.mp-tile .s', '.tok'];

async function checkPage(page, name) {
  await page.evaluate(() => document.fonts.ready);
  const m = await page.evaluate((cut) => ({
    w: document.documentElement.scrollWidth,
    dmSans: [...document.fonts].some(f => f.family.replace(/"/g, '') === 'DM Sans' && f.status === 'loaded'),
    text: document.body.innerText,
    cut: [...document.querySelectorAll(cut.join(','))].filter(e => e.offsetParent && e.scrollWidth > e.clientWidth + 1).map(e => e.className + ': ' + e.textContent.trim().slice(0, 40)),
    unlabelled: [...document.querySelectorAll('button, a, input, select')].filter(e => e.offsetParent
      && !(e.getAttribute('aria-label') || e.textContent.trim() || (e.labels && e.labels.length) || e.title)).map(e => e.outerHTML.slice(0, 80)),
  }), CUT);
  assert.ok(m.w <= 1280, `${name}: horizontal overflow ${m.w}px`);
  assert.ok(m.dmSans, `${name}: DM Sans not loaded`);
  assert.doesNotMatch(m.text, new RegExp('wor' + 'ker', 'i'), `${name}: says the old word on screen`);
  assert.doesNotMatch(m.text, /NaN|undefined|null/, `${name}: a broken value on screen`);
  assert.deepEqual(m.cut, [], `${name}: text cut off`);
  assert.deepEqual(m.unlabelled, [], `${name}: controls without a label`);
}

// Full page with the window made as tall as the page, so the sticky header and the daily log's sticky
// footer sit where a person sees them (top and bottom), not painted halfway down the picture.
async function fullShot(page, file) {
  const vp = page.viewportSize();
  await page.evaluate(() => scrollTo(0, 0));
  const h = await page.evaluate(() => document.documentElement.scrollHeight);
  await page.setViewportSize({ width: vp.width, height: Math.max(vp.height, h) });
  await page.screenshot({ path: file });
  await page.setViewportSize(vp);
}

async function shoot(page, name) {
  await checkPage(page, name);
  await page.evaluate(() => { const t = document.getElementById('toast'); if (t) t.classList.remove('active'); });
  for (const theme of ['light', 'dark']) {
    await page.evaluate(t => { document.documentElement.dataset.theme = t; document.body.classList.toggle('dark-mode', t === 'dark'); }, theme);
    await page.evaluate(() => document.fonts.ready);
    await fullShot(page, path.join(OUT, `4c-${name}-${theme}.png`));
  }
  await page.evaluate(() => { document.documentElement.dataset.theme = 'light'; document.body.classList.remove('dark-mode'); });
}

const toastSays = (page, re) => page.locator('#toast.active').filter({ hasText: re }).waitFor();
const cardOf = (page, id) => page.locator(`.kc[data-id="${id}"]`);
const stateIn = async (id) => (await api('GET', `/api/daily-log?date=${TODAY}`)).rows.find(r => r.employee.id === id);

// Placeholder faces (drawn here, not real people) for about half the employees, so the cards show photos.
async function seedPhotos(browser, ids) {
  const p = await browser.newPage({ viewport: { width: 240, height: 320 } });
  const skins = ['#C68E6A', '#8D5A3B', '#E0B48F', '#A8744F', '#F1C9A5'], bgs = ['#F6D7C3', '#D6E4F5', '#DDEFD9', '#F3E0F0', '#FCEBC4'];
  let i = 0;
  for (const id of Object.values(ids)) {
    if (i++ % 2) continue;
    await p.setContent(`<body style="margin:0"><svg width="240" height="320" viewBox="0 0 120 160"><rect width="120" height="160" fill="${bgs[i % 5]}"/>
      <ellipse cx="60" cy="160" rx="52" ry="46" fill="#4B5563"/><rect x="50" y="88" width="20" height="22" rx="8" fill="${skins[i % 5]}"/>
      <ellipse cx="60" cy="68" rx="23" ry="27" fill="${skins[i % 5]}"/><path d="M36 64c0-20 12-30 24-30s24 10 24 30c-6-10-16-14-24-14s-18 4-24 14z" fill="#2B1B12"/></svg></body>`);
    const png = await p.screenshot({ type: 'png' });
    await api('PUT', `/api/employees/${id}/photo`, { data: png.toString('base64') });
  }
  await p.close();
}

(async () => {
  const srv = await start({ port: 0, dir: path.join(tmp, 'data') });
  port = srv.port;
  const base = new URL(`http://127.0.0.1:${port}/`);
  const browser = await chromium.launch({ headless: true, args: ['--mute-audio'] });
  try {
    const data = await seed();
    await seedPhotos(browser, data.ids);
    const context = await browser.newContext({ viewport: { width: 1280, height: 1000 }, deviceScaleFactor: 2, colorScheme: 'light' });
    const page = await setupPage(context, base);

    // ---------------- Dashboard ----------------
    await page.goto(base.href + '#/dashboard');
    await page.locator('.dx-hero').waitFor();
    const dash = await api('GET', '/api/dashboard');
    const mp = await api('GET', '/api/manpower');
    const attn = await page.locator('.dash-attn').innerText();
    assert.match(attn, /The daily log has not been marked today/);
    assert.match(attn, /seat at .* open \d+ days?/);
    assert.match(attn, /come back from leave tomorrow|comes back from leave tomorrow/); // Tom Becker's sick leave ends today
    assert.match(await page.locator('.dx-sentence').innerText(), new RegExp(`^${dash.expected} people are working across 4 sites today\\. ${mp.total.shortage} seats? (is|are) still open\\.$`));
    assert.match(await page.locator('.dx-ledger').innerText(), new RegExp(`${mp.total.required - mp.total.shortage}\\s*/${mp.total.required}\\s*seats filled`));
    assert.equal(await page.locator('.dx-proj').count(), mp.site_totals.length);
    for (const s of mp.site_totals) {
      const proj = page.locator('.dx-proj', { has: page.locator('.dx-proj-name', { hasText: s.site }) });
      assert.equal(await proj.locator('.dx-s').count(), s.required, `${s.site}: one square per seat`);
      assert.equal(await proj.locator('.dx-s.op').count(), s.shortage, `${s.site}: open squares`);
    }
    assert.match(await page.locator('.dx-att-sum').innerText(), new RegExp(`^${dash.present} present · ${dash.absent} absent · ${dash.on_leave} on leave$`));
    assert.match(await page.locator('.dx-rail').innerText(), /Daniel Okafor/);
    await shoot(page, 'dashboard');
    // looking back: yesterday is fully marked
    await page.locator('#dashDate').fill(YESTERDAY);
    await page.locator('#dashDate').dispatchEvent('change');
    await page.locator('.dash-topbar', { hasText: 'Looking back' }).waitFor();
    assert.doesNotMatch(await page.locator('.dash-attn').innerText(), /not been marked/);
    assert.match(await page.locator('.dx-att-sum').innerText(), /^\d+ present · 2 absent/);
    // "Mark now" opens the daily log on the day shown
    await page.locator('#dashDate').fill(TODAY);
    await page.locator('#dashDate').dispatchEvent('change');
    await page.locator('.dash-topbar', { hasText: 'Live view' }).waitFor();
    await page.getByRole('link', { name: 'Mark now' }).first().click();
    await page.locator('.kc').first().waitFor();

    // ---------------- Daily log ----------------
    assert.equal(await page.locator('#dlDate').inputValue(), TODAY);
    const log0 = await api('GET', `/api/daily-log?date=${TODAY}`);
    assert.equal(await page.locator('.kc').count(), log0.rows.length);
    assert.ok(await page.locator('.kc-ph img').count() > 5, 'cards show photos');
    assert.match(await page.locator('.dl-stat.s-waiting').innerText(), new RegExp(`^${log0.rows.filter(r => r.state === 'unmarked').length}\\s+⏳ Waiting$`));
    const free = log0.rows.filter(r => r.state === 'unmarked' && !data.yAbsent.includes(r.employee.id) && r.employee.name !== data.long);
    const T = free[3].employee, U = free[9].employee;
    // one tap saves: T present, U absent, then Undo puts U back to waiting
    await cardOf(page, T.id).getByRole('button', { name: '✓ Present' }).click();
    await cardOf(page, T.id).and(page.locator('.present')).waitFor();
    assert.equal((await stateIn(T.id)).state, 'present');
    await cardOf(page, U.id).getByRole('button', { name: '✕ Absent' }).click();
    await toastSays(page, new RegExp(`${U.name}: absent`));
    assert.equal((await stateIn(U.id)).state, 'absent');
    await page.locator('#toast').getByRole('button', { name: 'Undo' }).click();
    await toastSays(page, /Put back/);
    await cardOf(page, U.id).and(page.locator('.waiting')).waitFor();
    assert.equal((await stateIn(U.id)).state, 'unmarked');
    // ⋯ opens the sheet: Absent with a reason chip, Done saves
    await cardOf(page, U.id).getByRole('button', { name: `More for ${U.name}` }).click();
    const sheet = page.getByRole('dialog', { name: U.name });
    await sheet.getByRole('button', { name: '✕ Absent' }).click();
    await sheet.getByRole('button', { name: 'Sick' }).click();
    await shoot(page, 'daily-log-sheet');
    await sheet.getByRole('button', { name: 'Done' }).click();
    await cardOf(page, U.id).locator('.kc-why', { hasText: 'Sick' }).waitFor();
    assert.deepEqual(Object.values((({ state, remark }) => ({ state, remark }))(await stateIn(U.id))), ['absent', 'Sick']);
    // Type absent list: badge endings are placed, an unknown line stays in the box with a message
    const V = free.slice(12, 15).map(r => r.employee);
    await page.getByRole('button', { name: 'Type absent list' }).click();
    const ts = page.getByRole('dialog', { name: 'Type the absent list' });
    await ts.getByLabel('Absent list').fill([...V.map(e => e.staff_id.slice(-4)), 'zzqx'].join('\n'));
    await ts.getByRole('button', { name: 'Mark absent' }).click();
    await ts.locator('#absMsg', { hasText: 'Not found: “zzqx”' }).waitFor();
    assert.equal(await ts.getByLabel('Absent list').inputValue(), 'zzqx');
    await ts.getByRole('button', { name: 'Cancel' }).click();
    for (const e of V) assert.equal((await stateIn(e.id)).state, 'absent');
    // Same as yesterday marks yesterday's two absent; Ctrl+Z undoes it
    await page.getByRole('button', { name: 'Same as yesterday' }).click();
    await toastSays(page, /2 employees marked absent/);
    for (const id of data.yAbsent) assert.equal((await stateIn(id)).state, 'absent');
    assert.equal((await stateIn(data.yAbsent[0])).remark, 'Bus strike');
    await page.locator('body').click({ position: { x: 5, y: 5 } });
    await page.keyboard.press('Control+z');
    await toastSays(page, /Put back 2 marks/);
    for (const id of data.yAbsent) assert.equal((await stateIn(id)).state, 'unmarked');
    await page.getByRole('button', { name: 'Same as yesterday' }).click();
    await toastSays(page, /2 employees marked absent/);
    await page.evaluate(() => scrollTo(0, 0));
    await shoot(page, 'daily-log');
    // Set the other N present: fills only the waiting, keeps every saved mark
    const waiting = (await api('GET', `/api/daily-log?date=${TODAY}`)).rows.filter(r => r.state === 'unmarked').length;
    await page.getByRole('button', { name: `Set the other ${waiting} present` }).click();
    await toastSays(page, new RegExp(`Set ${waiting} employees present`));
    const log1 = await api('GET', `/api/daily-log?date=${TODAY}`);
    assert.equal(log1.rows.filter(r => r.state === 'unmarked').length, 0);
    assert.deepEqual(log1.rows.filter(r => r.state === 'absent').map(r => r.employee.id).sort(), [U.id, ...V.map(e => e.id), ...data.yAbsent].sort());
    assert.ok(log1.rows.some(r => r.state === 'leave'));
    assert.equal(await page.getByRole('button', { name: 'All marked' }).isDisabled(), true);
    // the Absent tile shows only the absent cards
    await page.locator('.dl-stat.s-absent').click();
    assert.equal(await page.locator('.kc').count(), 6);
    await page.locator('.dl-stat.s-absent').click();

    // ---------------- Leave ----------------
    await page.goto(base.href + '#/leave');
    await page.locator('.lv-card').first().waitFor();
    const week = await page.locator('.lv-card').first().innerText();
    for (const n of ['Daniel Okafor', 'Maria Lopez', 'Tom Becker']) assert.match(week, new RegExp(n));
    const awayToday = new Set((await api('GET', `/api/leaves?from=${TODAY}&to=${TODAY}&status=approved`)).map(l => l.employee_id)).size;
    const todayLabel = new Date(TODAY + 'T00:00:00').toLocaleDateString(undefined, { weekday: 'short', day: 'numeric' });
    assert.ok(await page.locator('.ux-week .tile').evaluateAll((ts, n) => ts.some(t => t.querySelector('.n').textContent === String(n)), awayToday));
    assert.match(week, /is the thinnest day: \d people away at once/);
    assert.ok(todayLabel);
    await shoot(page, 'leave');
    // add: an overlap names the clashing leave; new dates save
    await page.getByRole('button', { name: '+ Add leave' }).click();
    const dlg = page.getByRole('dialog', { name: 'Add leave' });
    await dlg.getByLabel('Employee').selectOption({ label: `Daniel Okafor · NW-1003` });
    await dlg.getByLabel('Type').selectOption('Sick');
    await dlg.getByLabel('From').fill(addDays(1));
    await dlg.getByLabel('To (last day away)').fill(addDays(2));
    await dlg.getByRole('button', { name: 'Add leave' }).click();
    await page.locator('#leaveError', { hasText: 'Daniel Okafor already has Annual leave' }).waitFor();
    await shoot(page, 'leave-overlap');
    await dlg.getByLabel('From').fill(addDays(20));
    await dlg.getByLabel('To (last day away)').fill(addDays(21));
    await dlg.getByRole('button', { name: 'Add leave' }).click();
    await toastSays(page, /Added Sick leave for Daniel Okafor/);
    const added = (await api('GET', `/api/leaves?employee_id=${data.ids['Daniel Okafor']}`)).find(l => l.from_date === addDays(20));
    assert.equal(added.type, 'Sick');
    // edit
    await page.getByRole('button', { name: "Edit Daniel Okafor's Sick leave" }).click();
    await page.getByRole('dialog').getByLabel('To (last day away)').fill(addDays(22));
    await page.getByRole('dialog').getByRole('button', { name: 'Save changes' }).click();
    await toastSays(page, /Saved Sick leave/);
    assert.equal((await api('GET', `/api/leaves?employee_id=${data.ids['Daniel Okafor']}`)).find(l => l.id === added.id).to_date, addDays(22));
    // cancel + Undo, cancel again + Restore
    await page.getByRole('button', { name: "Cancel Daniel Okafor's Sick leave" }).click();
    await toastSays(page, /Cancelled Daniel Okafor's Sick leave/);
    const status = async () => (await api('GET', `/api/leaves?employee_id=${data.ids['Daniel Okafor']}`)).find(l => l.id === added.id).status;
    assert.equal(await status(), 'cancelled');
    await page.locator('#toast').getByRole('button', { name: 'Undo' }).click();
    await toastSays(page, /Restored/);
    assert.equal(await status(), 'approved');
    await page.getByRole('button', { name: "Cancel Daniel Okafor's Sick leave" }).click();
    await toastSays(page, /Cancelled/);
    await page.getByLabel(/Show cancelled/).check();
    await page.getByRole('button', { name: "Restore Daniel Okafor's Sick leave" }).click();
    await toastSays(page, /Restored/);
    assert.equal(await status(), 'approved');

    // ---------------- Manpower ----------------
    await page.goto(base.href + '#/manpower');
    await page.locator('.mp-site').first().waitFor();
    const mp2 = await api('GET', '/api/manpower');
    assert.equal(await page.locator('.mp-tile.req .n').innerText(), String(mp2.total.required));
    assert.equal(await page.locator('.mp-tile.act .n').innerText(), String(mp2.total.roster));
    assert.equal(await page.locator('.mp-tile.short .n').innerText(), String(mp2.total.shortage));
    assert.equal(await page.locator('.mp-site').count(), mp2.site_totals.length);
    const ht = mp2.site_totals.find(s => s.site === 'Harbor Tower');
    assert.match(await page.locator('.mp-site', { hasText: 'Harbor Tower' }).locator('tfoot').innerText(), new RegExp(`Site total\\s+${ht.required}\\s+${ht.roster}`, 'i'));
    await shoot(page, 'manpower');
    await page.getByRole('button', { name: '+ Set seats' }).click();
    await shoot(page, 'manpower-edit');
    const box = page.getByLabel('Seats needed: Harbor Tower, Electrician');
    const before = Number(await box.inputValue());
    await box.fill(String(before + 3));
    await box.press('Enter');
    await toastSays(page, new RegExp(`Harbor Tower · Electrician needs ${before + 3}`));
    const reqNow = async () => (await api('GET', `/api/requirements?site_id=${data.sites['Harbor Tower']}`)).find(r => r.position === 'Electrician').required;
    assert.equal(await reqNow(), before + 3);
    await page.locator('#toast').getByRole('button', { name: 'Undo' }).click();
    await toastSays(page, /Put back/);
    assert.equal(await reqNow(), before);

    // ---------------- other roles (last: the lock goes on, so the plain api() calls stop working) ----------------
    await api('POST', '/api/users', { username: 'omar.sup', full_name: 'Omar Haddad', role: 'supervisor', password: PASSWORD });
    await api('POST', '/api/users', { username: 'lina.view', full_name: 'Lina Berg', role: 'viewer', password: PASSWORD });
    await api('PUT', '/api/settings/lock', { lock: true, password: PASSWORD });
    for (const [username, role] of [['omar.sup', 'supervisor'], ['lina.view', 'viewer']]) {
      const ctx = await browser.newContext({ viewport: { width: 1280, height: 1000 }, deviceScaleFactor: 2 });
      const p = await setupPage(ctx, base);
      await p.goto(base.href);
      await p.getByLabel('Username').fill(username);
      await p.getByLabel('Password').fill(PASSWORD);
      await p.getByRole('button', { name: 'Sign In' }).click();
      await p.locator('#userRole', { hasText: role === 'supervisor' ? 'Supervisor' : 'Viewer' }).waitFor();
      await p.goto(base.href + '#/manpower');
      await p.locator('.mp-site').first().waitFor();
      assert.equal(await p.getByRole('button', { name: '+ Set seats' }).count(), 0, `${role} must not see Set seats`);
      assert.equal(await p.locator('.mp-in').count(), 0);
      await p.goto(base.href + '#/daily-log');
      await p.locator('.kc').first().waitFor();
      const canMark = role === 'supervisor';
      assert.equal(await p.locator('[data-mark]').count() > 0, canMark, `${role}: Present and Absent buttons`);
      assert.equal(await p.getByRole('button', { name: 'Type absent list' }).count(), canMark ? 1 : 0);
      if (!canMark) assert.match(await p.locator('.notice').first().innerText(), /You can view the log/);
      await p.goto(base.href + '#/leave');
      await p.locator('.lv-card').first().waitFor();
      assert.equal(await p.getByRole('button', { name: '+ Add leave' }).count(), canMark ? 1 : 0, `${role}: Add leave`);
      if (role === 'viewer') { await checkPage(p, 'leave-viewer'); await fullShot(p, path.join(OUT, '4c-leave-viewer-light.png')); }
      if (role === 'supervisor') {
        await p.goto(base.href + '#/manpower'); await p.locator('.mp-site').first().waitFor();
        await checkPage(p, 'manpower-supervisor'); await fullShot(p, path.join(OUT, '4c-manpower-supervisor-light.png'));
      }
      await ctx.close();
    }

    assert.deepEqual(problems, []);
    console.log('4c UI check passed. Shots:', fs.readdirSync(OUT).filter(f => f.startsWith('4c-')).join(', '));
  } finally {
    await browser.close();
    srv.server.closeAllConnections(); srv.server.close(); srv.app.close();
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5 });
  }
})().catch((e) => { console.error(e); process.exitCode = 1; });
