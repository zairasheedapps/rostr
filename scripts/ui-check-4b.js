'use strict';
// Phase 4b UI check: the Employees screen on a temp data dir with fake Northwind data, in headless, muted Chromium.
// Opens the list, a saved view, the side panel (Esc, arrows, edit) and bulk select + Undo; checks them in code and
// through the API; saves light + dark PNGs at 2x to docs/shots/4b-*.png. Run: node scripts/ui-check-4b.js
// Not part of `npm test` (needs Playwright, which is global on the dev PC, not a dependency).
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rostr-ui4b-'));
process.env.ROSTR_DATA = tmp;
const { start } = require('../server/main');
const OUT = path.join(__dirname, '..', 'docs', 'shots');
fs.mkdirSync(OUT, { recursive: true });
const KILL_MOTION = '*,*::before,*::after{transition:none!important;animation:none!important}';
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

const addDays = (n) => { const d = new Date(); d.setDate(d.getDate() + n); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };

async function seed() {
  await api('POST', '/api/setup', { company_name: 'Northwind Builders', weekly_off_days: [5],
    admin: { full_name: 'Sara Khan', username: 'sara.khan', password: 'northwind-demo-1' }, lock: false });
  const sites = {};
  for (const name of ['Harbor Tower', 'Riverside Mall', 'Airport Cargo', 'Depot North']) sites[name] = (await api('POST', '/api/sites', { name })).id;
  for (const value of ['Electrician', 'Mason', 'Driver', 'Supervisor', 'Security', 'Helper']) await api('POST', '/api/lists/positions', { value });
  const training = await api('POST', '/api/statuses', { label: 'On training', group: 'working', color: '#0369A1' });
  const fields = await api('GET', '/api/fields/employee');
  await api('PATCH', `/api/fields/employee/${fields.find(f => f.key === 'mobile').id}`, { show_list: true });
  await api('POST', '/api/fields/employee', { label: 'Safety card expiry', type: 'date', show_list: true });
  await api('POST', '/api/fields/employee', { label: 'Shoe size', type: 'number', show_list: true });
  await api('POST', '/api/fields/employee', { label: 'Crew', type: 'select', options: ['Day crew', 'Night crew'], show_filter: true });

  const first = ['Maria', 'Elena', 'Daniel', 'Lucas', 'Priya', 'Tom', 'Aisha', 'Kenji', 'Sofia', 'Omar', 'Grace', 'Ivan', 'Nora', 'Pedro', 'Hana', 'Samuel'];
  const last = ['Lopez', 'Petrova', 'Okafor', 'Silva', 'Nair', 'Becker', 'Mensah', 'Tanaka', 'Rossi', 'Haddad', 'Kim', 'Novak', 'Berg', 'Costa', 'Sato', 'Adeyemi'];
  const pos = ['Electrician', 'Mason', 'Driver', 'Supervisor', 'Security', 'Helper'];
  const siteNames = Object.keys(sites);
  const statusFor = (i) => (i % 13 === 5 ? 'inactive' : i % 11 === 7 ? 'resigned' : i % 17 === 9 ? 'offboarded' : i % 9 === 4 ? training.value : 'active');
  const ids = {};
  for (let i = 0; i < 48; i++) {
    const name = i === 47 ? 'Maximilian Alexander Constantine Bartholomew-Okonkwo-Fitzgerald' : `${first[i % 16]} ${last[(i + Math.floor(i / 16) * 3) % 16]}`;
    const e = await api('POST', '/api/employees', {
      staff_id: `NW-${1001 + i}`, name, status: statusFor(i), site_id: sites[siteNames[i % 4]], position: pos[i % 6],
      joining_date: `202${2 + (i % 4)}-${String(1 + (i % 12)).padStart(2, '0')}-${String(1 + (i % 27)).padStart(2, '0')}`,
      last_working_date: statusFor(i) === 'offboarded' || statusFor(i) === 'resigned' ? addDays(-10 - i) : null,
      custom: { mobile: `(555) 01${String(i).padStart(2, '0')}-${2200 + i * 37}`, safety_card_expiry: i === 2 ? addDays(3) : `2027-0${1 + (i % 9)}-1${i % 9}`,
        shoe_size: 38 + (i % 8), crew: i % 3 ? 'Day crew' : 'Night crew' },
    });
    ids[name] = e.id;
  }
  await api('POST', '/api/leaves', { employee_id: ids['Daniel Okafor'], type: 'Annual', from_date: addDays(0), to_date: addDays(4) });
  await api('POST', '/api/leaves', { employee_id: ids['Daniel Okafor'], type: 'Sick', from_date: addDays(-6), to_date: addDays(-6) });
  await api('PATCH', `/api/employees/${ids['Daniel Okafor']}`, { site_id: sites['Riverside Mall'], effective_date: addDays(-19) });
  await api('PATCH', `/api/employees/${ids['Daniel Okafor']}`, { site_id: sites['Harbor Tower'] }); // back, so the history shows two moves
  return { sites, ids, training: training.value };
}

async function setupPage(context, base) {
  const page = await context.newPage();
  page.on('request', r => { const h = new URL(r.url()).host; if (!/^(blob|data):/.test(r.url()) && h !== base.host) problems.push(`request to another host: ${r.url()}`); });
  page.on('console', m => { if (m.type() === 'error') problems.push(`console error: ${m.text()}`); });
  page.on('pageerror', e => problems.push(`page error: ${e.message}`));
  await page.addInitScript(css => addEventListener('DOMContentLoaded', () => {
    const s = document.createElement('style'); s.textContent = css; document.head.append(s);
  }), KILL_MOTION);
  return page;
}

async function checkPage(page, name) {
  await page.evaluate(() => document.fonts.ready);
  const m = await page.evaluate(() => ({
    w: document.documentElement.scrollWidth,
    dmSans: [...document.fonts].some(f => f.family.replace(/"/g, '') === 'DM Sans' && f.status === 'loaded'),
    text: document.body.innerText,
    // text must wrap, never be cut: no name, pill or panel value wider than its box
    cut: [...document.querySelectorAll('.emp-name, .emp-sub, .emp-body p, .pill, .wrow .t, .wrow .s, .ux-kv b, .status-btn, .chip')]
      .filter(e => e.offsetParent && e.scrollWidth > e.clientWidth + 1).map(e => e.className + ': ' + e.textContent.trim().slice(0, 40)),
    unlabelled: [...document.querySelectorAll('button, a, input, select')].filter(e => e.offsetParent
      && !(e.getAttribute('aria-label') || e.textContent.trim() || (e.labels && e.labels.length) || e.title)).map(e => e.outerHTML.slice(0, 80)),
  }));
  assert.ok(m.w <= 1280, `${name}: horizontal overflow ${m.w}px`);
  assert.ok(m.dmSans, `${name}: DM Sans not loaded`);
  assert.doesNotMatch(m.text, new RegExp('wor' + 'ker', 'i'), `${name}: says the old word on screen`);
  assert.deepEqual(m.cut, [], `${name}: text cut off`);
  assert.deepEqual(m.unlabelled, [], `${name}: controls without a label`);
}

async function shoot(page, name) {
  await checkPage(page, name);
  for (const theme of ['light', 'dark']) {
    await page.evaluate(t => { document.documentElement.dataset.theme = t; document.body.classList.toggle('dark-mode', t === 'dark'); }, theme);
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({ path: path.join(OUT, `4b-${name}-${theme}.png`) });
  }
  await page.evaluate(() => { document.documentElement.dataset.theme = 'light'; document.body.classList.remove('dark-mode'); });
}

const statusPressed = (page) => page.locator('.status-btn[aria-pressed=true]').innerText();

(async () => {
  const srv = await start({ port: 0, dir: path.join(tmp, 'data') });
  port = srv.port;
  const base = new URL(`http://127.0.0.1:${port}/`);
  const browser = await chromium.launch({ headless: true, args: ['--mute-audio'] });
  try {
    const data = await seed();
    const context = await browser.newContext({ viewport: { width: 1280, height: 1100 }, deviceScaleFactor: 2, colorScheme: 'light' });
    const page = await setupPage(context, base);
    page.setDefaultTimeout(10000);
    await page.goto(base.href + '#/employees');
    await page.locator('.emp-card').first().waitFor();

    // ---- list: counts from the API, grouped by site
    const all = (await api('GET', '/api/employees?size=500')).items;
    assert.equal(all.length, 48);
    assert.equal(await page.getByRole('button', { name: /^All \(48\)$/ }).count(), 1);
    const active = all.filter(e => e.status === 'active').length;
    assert.equal(await page.locator('.status-btn[data-status=active]').innerText(), `✅ Active (${active})`);
    assert.match(await page.locator('.emp-count').innerText(), /^Showing 48 of 48 employees, grouped by site$/);
    assert.equal(await page.locator('.site-bar').count(), 4);
    assert.match(await page.locator('.emp-card').first().innerText(), /Safety card expiry:.*Shoe size:/s);
    await shoot(page, 'list');

    // ---- search
    await page.getByLabel('Search the employee list').fill('okafor');
    assert.match(await page.locator('.emp-count').innerText(), /^Showing \d+ of 48/);
    assert.ok(await page.locator('.emp-card', { hasText: 'Daniel Okafor' }).count() >= 1);
    assert.equal(await page.locator('.emp-card', { hasText: 'Maria Lopez' }).count(), 0);
    await page.getByLabel('Search the employee list').fill('zzzz');
    assert.match(await page.locator('.stub').innerText(), /Nothing found for “zzzz”/);
    await page.getByLabel('Search the employee list').fill('');

    // ---- Columns: hide Shoe size, then back
    await page.getByRole('button', { name: 'Columns' }).click();
    await page.getByRole('checkbox', { name: 'Shoe size' }).uncheck();
    assert.doesNotMatch(await page.locator('#empList').innerText(), /Shoe size:/);
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('.pop-card').count(), 0);

    // ---- filters + status, then save as a view (stored on the server for this user)
    await page.getByLabel('Filter by Site').selectOption({ label: 'Harbor Tower' });
    await page.locator(`.status-btn[data-status=${data.training}]`).click();
    const expected = all.filter(e => e.status === data.training && e.site_id === data.sites['Harbor Tower']).length;
    assert.ok(expected > 0);
    assert.equal(await page.locator('.emp-card').count(), expected);
    await page.getByRole('button', { name: '+ Save this view' }).click();
    await page.getByLabel('View name').fill('Harbor Tower on training');
    await page.getByLabel('View name').press('Enter');
    await page.getByRole('button', { name: 'Harbor Tower on training', exact: true }).waitFor();
    const saved = await api('GET', '/api/views?entity=employee');
    assert.equal(saved.length, 1);
    assert.equal(saved[0].query.status, data.training);
    assert.ok(!saved[0].query.columns.includes('shoe_size'));

    // reload: the view comes back from the server and applies status, filter and columns
    await page.reload();
    await page.locator('.emp-card').first().waitFor();
    await page.getByRole('button', { name: 'All employees', exact: true }).click();
    assert.equal(await statusPressed(page), 'All (48)');
    await page.getByRole('button', { name: 'Harbor Tower on training', exact: true }).click();
    assert.match(await statusPressed(page), /On training/);
    assert.equal(await page.getByLabel('Filter by Site').inputValue(), String(data.sites['Harbor Tower']));
    assert.equal(await page.locator('.emp-card').count(), expected);
    assert.doesNotMatch(await page.locator('#empList').innerText(), /Shoe size:/);
    await shoot(page, 'view');
    await page.getByRole('button', { name: 'All employees', exact: true }).click();

    // ---- employee sheet: open by name, arrows move, Esc closes and gives focus back, edit (with a photo) saves
    await page.getByRole('button', { name: 'Daniel Okafor', exact: true }).first().click();
    const panel = page.getByRole('dialog', { name: 'Daniel Okafor' });
    await panel.getByText('Timeline').waitFor();
    const ptext = await panel.innerText();
    assert.match(ptext, /On leave until/);
    assert.match(ptext, /Safety card expiry/);
    assert.match(ptext, /Annual leave ·/);
    assert.match(ptext, /Site: Riverside Mall → Harbor Tower/);
    const box = await panel.locator('.modal-content').boundingBox();
    assert.ok(Math.abs(box.x + box.width / 2 - 640) < 4, 'the sheet is centred');
    await shoot(page, 'panel');

    // ---- plans: leave, a site move for later (cancel + Undo), a status change today (Ctrl+Z), a last working day
    const T = await page.evaluate(() => todayIso());
    const plus = (n) => page.evaluate(([t, k]) => addDaysIso(t, k), [T, n]);
    const did = data.ids['Daniel Okafor'];
    await panel.getByRole('button', { name: 'Plan leave' }).click();
    const pl = page.getByRole('dialog', { name: 'Plan leave' });
    await pl.getByLabel('First day of leave').fill(await plus(40));
    await pl.getByLabel('Last day of leave').fill(await plus(46));
    await pl.locator('#plSum', { hasText: 'working day' }).waitFor();
    await shoot(page, 'plan-leave', { full: false });
    await page.keyboard.press('Escape'); // closes only the plan sheet
    assert.equal(await pl.count(), 0);
    await panel.getByText('Timeline').waitFor();
    await panel.getByRole('button', { name: 'Plan leave' }).click();
    await pl.getByLabel('First day of leave').fill(await plus(40));
    await pl.getByLabel('Last day of leave').fill(await plus(46));
    await pl.getByRole('button', { name: /Save leave/ }).click();
    await page.getByRole('status').filter({ hasText: 'Leave saved' }).waitFor();
    const from40 = await plus(40);
    assert.ok((await api('GET', `/api/leaves?employee_id=${did}`)).some(l => l.from_date === from40 && l.status === 'approved'));

    await panel.getByRole('button', { name: 'Move to another site' }).click();
    const mv = page.getByRole('dialog', { name: 'Move to another site' });
    await mv.getByLabel('New site').selectOption({ label: 'Airport Cargo' });
    await mv.getByLabel('From').fill(await plus(20));
    await mv.locator('#plWhen', { hasText: 'Changes by itself' }).waitFor();
    await mv.getByRole('button', { name: 'Save' }).click();
    await page.getByRole('status').filter({ hasText: 'Planned for' }).waitFor();
    await panel.locator('.pl-item', { hasText: 'Moves to Airport Cargo' }).waitFor();
    assert.equal((await api('GET', `/api/employees/${did}/plans`)).items.length, 1);

    await panel.getByRole('button', { name: 'Set last working day' }).click();
    const ld = page.getByRole('dialog', { name: 'Set last working day' });
    await ld.getByLabel('Last working day').fill(await plus(60));
    await ld.getByRole('button', { name: 'Save' }).click();
    await page.getByRole('status').filter({ hasText: 'Last working day set' }).waitFor();
    await panel.locator('.pl-item', { hasText: 'Last working day' }).waitFor();
    await shoot(page, 'plans', { full: false });
    await page.locator('#toast').getByRole('button', { name: 'Undo' }).click();
    await page.getByRole('status').filter({ hasText: 'Undone' }).waitFor();
    assert.equal((await api('GET', `/api/employees/${did}`)).last_working_date, null);

    await panel.locator('.pl-item', { hasText: 'Moves to Airport Cargo' }).getByRole('button', { name: /Cancel/ }).click();
    await page.getByRole('status').filter({ hasText: 'Plan cancelled' }).waitFor();
    assert.equal((await api('GET', `/api/employees/${did}/plans`)).items.length, 0);
    await page.locator('#toast').getByRole('button', { name: 'Undo' }).click();
    await panel.locator('.pl-item', { hasText: 'Moves to Airport Cargo' }).waitFor();
    await panel.locator('.pl-item', { hasText: 'Moves to Airport Cargo' }).getByRole('button', { name: /Cancel/ }).click();
    await page.getByRole('status').filter({ hasText: 'Plan cancelled' }).waitFor();

    await panel.getByRole('button', { name: 'Change status' }).click();
    const cs = page.getByRole('dialog', { name: 'Change status' });
    await cs.getByLabel('New status').selectOption('inactive');
    await cs.getByLabel('From').fill(T);
    await cs.locator('#plWhen', { hasText: 'this changes now' }).waitFor();
    await cs.getByRole('button', { name: 'Save' }).click();
    await page.getByRole('status').filter({ hasText: 'Status changed to Inactive' }).waitFor();
    assert.equal((await api('GET', `/api/employees/${did}`)).status, 'inactive');
    await panel.locator('[data-close]').first().focus();
    await page.keyboard.press('Control+z');
    await page.getByRole('status').filter({ hasText: 'Undone' }).waitFor();
    assert.equal((await api('GET', `/api/employees/${did}`)).status, 'active');
    await page.keyboard.press('ArrowDown');
    await page.waitForFunction(() => document.querySelector('.emp-sheet h2').textContent !== 'Daniel Okafor');
    await page.keyboard.press('ArrowUp');
    await panel.getByText('Timeline').waitFor();
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('.modal').count(), 0);
    assert.equal(await page.evaluate(() => document.activeElement.dataset.openid), String(data.ids['Daniel Okafor']));

    await page.getByRole('button', { name: 'Edit Daniel Okafor' }).click();
    const form = page.getByRole('dialog', { name: 'Edit Daniel Okafor' });
    await form.getByLabel('Position').waitFor();
    await form.getByLabel('Position').selectOption('Driver');
    await form.getByLabel('Shoe size').fill('44');
    const png = await page.screenshot({ clip: { x: 0, y: 0, width: 60, height: 80 } });
    await form.locator('#phFile').setInputFiles({ name: 'face.png', mimeType: 'image/png', buffer: png });
    await form.locator('#phPrev img').waitFor();
    await shoot(page, 'edit');
    await form.getByRole('button', { name: 'Save changes' }).click();
    await panel.getByText('Timeline').waitFor();
    const daniel = await api('GET', `/api/employees/${data.ids['Daniel Okafor']}`);
    assert.equal(daniel.position, 'Driver');
    assert.equal(daniel.custom.shoe_size, 44);
    assert.equal(daniel.name, 'Daniel Okafor'); // untouched keys stay
    assert.ok(daniel.photo_at, 'the photo was saved');
    await panel.locator('.sheet-photo img').waitFor();
    await page.keyboard.press('Escape');
    await page.locator(`.emp-card[data-id="${daniel.id}"] .emp-ava img`).waitFor();

    // ---- bulk: select 3 at Harbor Tower, move to Riverside Mall, Undo; then a status change undone with Ctrl+Z
    const picks = all.filter(e => e.site_id === data.sites['Harbor Tower']).slice(0, 3).map(e => e.id);
    for (const id of picks) await page.locator(`.emp-card[data-id="${id}"] [data-pick]`).check();
    const bar = page.getByRole('toolbar', { name: '3 employees selected' });
    await bar.waitFor();
    const before = Object.fromEntries((await Promise.all(picks.map(id => api('GET', `/api/employees/${id}`)))).map(e => [e.id, e]));
    assert.ok(picks.every(id => before[id].site_id === data.sites['Harbor Tower']));
    await bar.getByRole('button', { name: 'Move site' }).click();
    await page.getByRole('menuitem', { name: 'Riverside Mall' }).click();
    await page.getByRole('status').filter({ hasText: 'Moved 3 employees to Riverside Mall' }).waitFor();
    for (const id of picks) assert.equal((await api('GET', `/api/employees/${id}`)).site_id, data.sites['Riverside Mall']);
    await page.locator(`.emp-card[data-id="${picks[0]}"]`).scrollIntoViewIfNeeded();
    await shoot(page, 'bulk');
    await page.locator('#toast').getByRole('button', { name: 'Undo' }).click();
    await page.getByRole('status').filter({ hasText: 'Undone: 3 employees put back' }).waitFor();
    for (const id of picks) assert.equal((await api('GET', `/api/employees/${id}`)).site_id, data.sites['Harbor Tower']);

    await bar.getByRole('button', { name: 'Status' }).click();
    await page.getByRole('menuitem', { name: 'Inactive' }).click();
    await page.getByRole('status').filter({ hasText: 'Set 3 employees to Inactive' }).waitFor();
    for (const id of picks) assert.equal((await api('GET', `/api/employees/${id}`)).status, 'inactive');
    await page.locator('body').click({ position: { x: 5, y: 5 } });
    await page.keyboard.press('Control+z');
    await page.getByRole('status').filter({ hasText: 'Undone' }).waitFor();
    for (const id of picks) assert.equal((await api('GET', `/api/employees/${id}`)).status, before[id].status);
    await page.getByRole('button', { name: 'Clear selection' }).click();
    assert.equal(await page.getByRole('toolbar').count(), 0);

    // ---- a viewer-free check of the global search box
    await page.getByLabel('Search employees, sites').fill('Petrova');
    await page.getByLabel('Search employees, sites').press('Enter');
    assert.equal(await page.getByLabel('Search the employee list').inputValue(), 'Petrova');

    assert.deepEqual(problems, []);
    console.log('4b UI check passed. Shots:', fs.readdirSync(OUT).filter(f => f.startsWith('4b-')).join(', '));
  } finally {
    await browser.close();
    srv.server.closeAllConnections(); srv.server.close(); srv.app.close();
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5 });
  }
})().catch((e) => { console.error(e); process.exitCode = 1; });
