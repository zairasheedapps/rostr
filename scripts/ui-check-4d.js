'use strict';
// Phase 4d UI check: first run, sample data, the field editor and the other settings, Excel import, Ctrl+K quick find
// and the share report, on a temp data dir in headless, muted Chromium. Checks each step in code and through the API,
// and saves light + dark PNGs at 2x to docs/shots/4d-*.png. Ends with a viewer and a supervisor signing in.
// Run: node scripts/ui-check-4d.js. Not part of `npm test` (needs Playwright, which is global on the dev PC).
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const assert = require('node:assert/strict');
const ExcelJS = require('exceljs');
const { chromium } = require('playwright');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rostr-ui4d-'));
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

const CUT = ['.wrow .t', '.wrow .s', '.tile .s', '.ss-name', '.ss-row .s', '.ss-badge', '.ss-section-sub', '.ss-nav-btn', '.imp-map th', '.imp-map td', '.imp-drop .t',
  '.imp-file .t', '.imp-done .t', '.imp-bar', '.ux-setup .step', '.qk-list .t', '.qk-list .s', '.ux-bubble', '.dlg-text', '.type-card', '.toggle-label', '.preview-table td'];

async function checkPage(page, name) {
  await page.evaluate(() => document.fonts.ready);
  const m = await page.evaluate((cut) => ({
    w: document.documentElement.scrollWidth,
    dmSans: [...document.fonts].some(f => f.family.replace(/"/g, '') === 'DM Sans' && f.status === 'loaded'),
    text: document.body.innerText,
    cut: [...document.querySelectorAll(cut.join(','))].filter(e => e.offsetParent && e.scrollWidth > e.clientWidth + 1).map(e => e.className + ': ' + e.textContent.trim().slice(0, 40)),
    unlabelled: [...document.querySelectorAll('button, a, input, select, textarea')].filter(e => e.offsetParent && e.type !== 'hidden'
      && !(e.getAttribute('aria-label') || e.textContent.trim() || (e.labels && e.labels.length) || e.title)).map(e => e.outerHTML.slice(0, 80)),
  }), CUT);
  assert.ok(m.w <= 1280, `${name}: horizontal overflow ${m.w}px`);
  assert.ok(m.dmSans, `${name}: DM Sans not loaded`);
  assert.doesNotMatch(m.text, new RegExp('wor' + 'ker', 'i'), `${name}: says the old word on screen`);
  assert.doesNotMatch(m.text, /NaN|undefined|null|\[object/, `${name}: a broken value on screen`);
  assert.doesNotMatch(m.text, /\ba employee/i, `${name}: "a employee"`);
  assert.deepEqual(m.cut, [], `${name}: text cut off`);
  assert.deepEqual(m.unlabelled, [], `${name}: controls without a label`);
}

async function fullShot(page, file) {
  const vp = page.viewportSize();
  await page.evaluate(() => scrollTo(0, 0));
  const h = await page.evaluate(() => document.documentElement.scrollHeight);
  await page.setViewportSize({ width: vp.width, height: Math.max(vp.height, h) });
  await page.screenshot({ path: file });
  await page.setViewportSize(vp);
}

// full: the whole page; otherwise the window as a person sees it (dialogs sit in the middle of it)
async function shoot(page, name, { full = true } = {}) {
  await checkPage(page, name);
  await page.evaluate(() => { const t = document.getElementById('toast'); if (t) t.classList.remove('active'); });
  for (const theme of ['light', 'dark']) {
    await page.evaluate(t => { document.documentElement.dataset.theme = t; document.body.classList.toggle('dark-mode', t === 'dark'); }, theme);
    await page.evaluate(() => document.fonts.ready);
    const file = path.join(OUT, `4d-${name}-${theme}.png`);
    if (full) await fullShot(page, file); else await page.screenshot({ path: file });
  }
  await page.evaluate(() => { document.documentElement.dataset.theme = 'light'; document.body.classList.remove('dark-mode'); });
}

const toastSays = (page, re) => page.locator('#toast.active').filter({ hasText: re }).waitFor();
const dialog = (page) => page.locator('.modal.active[role=dialog]');

async function xlsx(file, rows) {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Sheet1');
  for (const r of rows) ws.addRow(r);
  await wb.xlsx.writeFile(file);
  return file;
}

(async () => {
  const srv = await start({ port: 0, dir: path.join(tmp, 'data') });
  port = srv.port;
  const base = new URL(`http://127.0.0.1:${port}/`);
  const browser = await chromium.launch({ headless: true, args: ['--mute-audio'] });
  try {
    const offDay = (new Date().getDay() + 3) % 7; // never today or yesterday
    await api('POST', '/api/setup', { company_name: 'Northwind Builders', weekly_off_days: [offDay],
      admin: { full_name: 'Sara Khan', username: 'sara.khan', password: PASSWORD }, lock: false });
    const context = await browser.newContext({ viewport: { width: 1280, height: 1000 }, deviceScaleFactor: 2, colorScheme: 'light' });
    await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: base.origin });
    const page = await setupPage(context, base);

    // ---------------- first run: checklist and sample data ----------------
    await page.goto(base.href + '#/dashboard');
    await page.locator('.ux-setup').waitFor();
    assert.match(await page.locator('.ux-setup').innerText(), /1 of 6 done/);
    assert.match(await page.locator('.ux-setup .step.now').innerText(), /Add your sites\s*Start/);
    assert.equal(await page.locator('.stats-grid .tile').count(), 5);
    await page.getByRole('button', { name: 'Load sample data' }).waitFor();
    await shoot(page, 'first-run');
    await page.getByRole('button', { name: 'Load sample data' }).click();
    await toastSays(page, /Sample data loaded: 48 employees at 4 sites/);
    await page.locator('.dx-hero').waitFor();
    const gs = await api('GET', '/api/getting-started');
    assert.equal(gs.employees, 48); assert.equal(gs.sites, 4); assert.equal(gs.marked_days, 1);
    assert.match(await page.locator('.ux-setup').innerText(), /5 of 6 done/);
    assert.match(await page.locator('.ux-setup .step.now').innerText(), /Invite a supervisor/);
    const dash = await api('GET', '/api/dashboard');
    const expired = dash.expiring.filter(x => x.days_left < 0).length, due = dash.expiring.length - expired;
    assert.ok(expired >= 1 && due >= 1, 'sample data has an expired and a due safety card');
    const attn = await page.locator('.dash-attn').innerText();
    assert.match(attn, new RegExp(`Safety card expiry: ${expired} expired, ${due} due within 30 days`));
    assert.equal(await page.getByRole('button', { name: 'Load sample data' }).count(), 0);
    await shoot(page, 'dashboard-sample');
    // a second load is refused by the server
    await assert.rejects(api('POST', '/api/sample-data'), /409/);

    // ---------------- settings: the field editor ----------------
    await page.getByRole('link', { name: 'Settings' }).click();
    await page.locator('.ss-nav-btn.on', { hasText: 'Custom fields' }).waitFor();
    assert.match(location(page), /#\/settings$/);
    const safetyRow = page.locator('.ss-row', { hasText: 'Safety card expiry' });
    assert.match(await safetyRow.innerText(), /Date[\s\S]*In list[\s\S]*Reminds 30 days before/);
    // add a date field that reminds 14 days ahead
    await page.getByRole('button', { name: '+ Add field' }).click();
    await dialog(page).waitFor();
    await dialog(page).getByLabel('Name', { exact: true }).fill('Visa expiry');
    await page.getByRole('radio', { name: 'Date' }).check();
    await page.getByLabel('Remind me').check();
    await page.getByLabel('Days before the date').fill('14');
    await shoot(page, 'field-editor', { full: false });
    await page.getByRole('button', { name: '💾 Save field' }).click();
    await toastSays(page, /Visa expiry added/);
    let visa = (await api('GET', '/api/fields/employee')).find(f => f.label === 'Visa expiry');
    assert.equal(visa.type, 'date'); assert.equal(visa.remind_days, 14); assert.equal(visa.show_list, true);
    // edit: 21 days
    await page.getByRole('button', { name: 'Edit Visa expiry' }).click();
    assert.equal(await page.getByLabel('Days before the date').inputValue(), '14');
    await page.getByLabel('Days before the date').fill('21');
    await page.getByRole('button', { name: '💾 Save field' }).click();
    await toastSays(page, /Visa expiry saved/);
    visa = (await api('GET', '/api/fields/employee')).find(f => f.label === 'Visa expiry');
    assert.equal(visa.remind_days, 21);
    assert.match(await page.locator('.ss-row', { hasText: 'Visa expiry' }).innerText(), /Reminds 21 days before/);
    // reorder: up one place
    const order = async () => (await api('GET', '/api/fields/employee')).map(f => f.label);
    const before = await order();
    await page.getByRole('button', { name: 'Move Visa expiry up' }).click();
    await page.waitForFunction(() => document.activeElement && /Visa expiry/.test(document.activeElement.getAttribute('aria-label') || ''));
    const after = await order();
    assert.equal(after.indexOf('Visa expiry'), before.indexOf('Visa expiry') - 1);
    // archive with Undo, archive again, restore from the archived list
    await page.getByRole('button', { name: 'Archive Visa expiry' }).click();
    await toastSays(page, /Visa expiry archived/);
    assert.ok(!(await order()).includes('Visa expiry'));
    await page.locator('#toast').getByRole('button', { name: 'Undo' }).click();
    await toastSays(page, /Visa expiry is back/);
    assert.ok((await order()).includes('Visa expiry'));
    await page.getByRole('button', { name: 'Archive Visa expiry' }).click();
    await page.getByRole('button', { name: 'Restore Visa expiry' }).waitFor();
    await shoot(page, 'settings-fields');
    await page.getByRole('button', { name: 'Restore Visa expiry' }).click();
    await toastSays(page, /Field restored/);
    assert.equal((await api('GET', '/api/fields/employee')).find(f => f.label === 'Visa expiry').remind_days, 21);
    // a removed choice still in use: the editor asks what those employees get instead
    const one = (await api('GET', '/api/employees?size=1')).items[0];
    await api('PATCH', `/api/employees/${one.id}`, { custom: { education: 'Diploma' } });
    await page.getByRole('button', { name: 'Edit Education' }).click();
    const opts = page.getByLabel('Choices, one per line');
    await opts.fill((await opts.inputValue()).split('\n').filter(o => o !== 'Diploma').join('\n'));
    await page.getByRole('button', { name: '💾 Save field' }).click();
    await dialog(page).locator('#fErr', { hasText: '1 employee has a choice you removed' }).waitFor();
    await page.getByLabel('Employees who have a removed choice get').selectOption('Bachelor');
    await page.getByRole('button', { name: '💾 Save field' }).click();
    await toastSays(page, /Education saved/);
    assert.equal((await api('GET', `/api/employees/${one.id}`)).custom.education, 'Bachelor');

    // ---------------- the other settings rows ----------------
    await page.getByRole('link', { name: 'Statuses' }).click();
    await page.locator('.ss-row', { hasText: 'Resigned' }).waitFor();
    await page.getByRole('link', { name: 'Sites and lists' }).click();
    await page.getByLabel('New position').fill('Welder');
    await page.getByLabel('New position').press('Enter');
    await toastSays(page, /Welder added/);
    assert.ok((await api('GET', '/api/lists/positions')).some(v => v.value === 'Welder'));
    await shoot(page, 'settings-lists');
    await page.getByRole('link', { name: 'Calendar and holidays' }).click();
    const year = new Date().getFullYear();
    await page.getByLabel('Holiday date').fill(`${year}-12-31`);
    await page.getByLabel('Holiday name').fill('Year end');
    await page.getByRole('button', { name: 'Add holiday' }).click();
    await toastSays(page, /Year end added/);
    await page.getByRole('button', { name: 'Remove Year end' }).click();
    await dialog(page).getByRole('button', { name: 'Cancel' }).click(); // asks first; Cancel keeps it
    assert.equal((await api('GET', `/api/holidays?year=${year}`)).length, 1);
    await page.getByRole('button', { name: 'Remove Year end' }).click();
    await dialog(page).getByRole('button', { name: 'Remove holiday' }).click();
    await toastSays(page, /Year end removed/);
    assert.equal((await api('GET', `/api/holidays?year=${year}`)).length, 0);
    await page.getByRole('link', { name: 'Users' }).click();
    await page.locator('.ss-row', { hasText: 'Sara Khan' }).waitFor();
    await page.getByRole('link', { name: 'Backups' }).click();
    await page.getByRole('button', { name: 'Make a backup now' }).click();
    await toastSays(page, /Backup made/);
    await page.getByRole('button', { name: 'Restore…' }).first().click();
    assert.match(await dialog(page).innerText(), /Restore this backup\?/);
    await page.keyboard.press('Escape'); // Esc closes the dialog without restoring
    assert.equal(await dialog(page).count(), 0);
    await page.getByRole('link', { name: 'Workspace' }).click();
    await page.getByRole('button', { name: 'Delete workspace…' }).click();
    await dialog(page).getByLabel('Company name').waitFor();
    await shoot(page, 'workspace-delete', { full: false });
    await dialog(page).getByRole('button', { name: 'Cancel' }).click();
    assert.equal((await api('GET', '/api/me')).company_name, 'Northwind Builders');

    // ---------------- import ----------------
    const bad = await xlsx(path.join(tmp, 'bad.xlsx'), [
      ['Emp No', 'Full Name', 'Job', 'Project', 'Mobile', 'Safety Card Expiry', 'Remarks'],
      ['NW-2001', 'Ana Ruiz', 'Electrician', 'Harbor Tower', '555-0170', new Date(Date.UTC(2027, 2, 12)), 'Gate pass B'],
      ['NW-1001', 'Tariq Bell', 'Mason', 'Riverside Mall', '555-0171', null, null], // badge already used
      ['NW-2003', null, 'Driver', 'Airport Cargo', 'not a phone', null, null],      // no name, bad phone
    ]);
    await page.getByRole('link', { name: 'Import' }).click();
    await page.locator('#impFile').setInputFiles(bad);
    await page.locator('.imp-row').first().waitFor();
    // common header names match on their own: Emp No, Full Name, Job, Project
    assert.equal(await page.getByLabel('Rostr field for Emp No').inputValue(), 'core:staff_id');
    assert.equal(await page.getByLabel('Rostr field for Full Name').inputValue(), 'core:name');
    assert.equal(await page.getByLabel('Rostr field for Job').inputValue(), 'core:position');
    assert.equal(await page.getByLabel('Rostr field for Project').inputValue(), 'core:site_id');
    assert.equal(await page.getByLabel('Rostr field for Mobile').inputValue(), 'custom:mobile');
    assert.equal(await page.getByLabel('Rostr field for Safety Card Expiry').inputValue(), 'custom:safety_card_expiry');
    assert.match(await page.locator('.imp-file').innerText(), /bad\.xlsx[\s\S]*3 rows · 7 columns/);
    assert.match(await page.locator('.imp-need').innerText(), /Staff ID ← Emp No[\s\S]*Name ← Full Name/);
    // taking Staff ID away: the needs bar turns red and Check rows says why before sending
    await page.getByLabel('Rostr field for Emp No').selectOption('skip');
    assert.match(await page.locator('.imp-chip.miss').innerText(), /Staff ID/);
    await page.getByRole('button', { name: 'Check rows →' }).click();
    await page.locator('.error-message.show', { hasText: 'Match one column to Staff ID' }).waitFor();
    await page.getByLabel('Rostr field for Emp No').selectOption('core:staff_id');
    await page.getByLabel('Rostr field for Remarks').selectOption('skip');
    assert.match(await page.locator('.imp-row', { hasText: 'Remarks' }).innerText(), /Skipped/);
    assert.match(await page.locator('.imp-row', { hasText: 'Emp No' }).innerText(), /Found it/);
    await shoot(page, 'import-map');
    await page.getByRole('button', { name: 'Check rows →' }).click();
    await page.locator('.imp-tiles').waitFor();
    const tiles = await page.locator('.imp-tiles').innerText();
    assert.match(tiles, /1\s*New employees[\s\S]*1\s*Already in Rostr[\s\S]*1\s*Rows with a problem/);
    const errText = await page.locator('.imp-errors').innerText();
    assert.match(errText, /4\tFull Name\t—\tName is required/);
    assert.ok(!(await api('GET', '/api/employees?size=500')).items.some(e => e.staff_id === 'NW-2001'), 'the check saves nothing');
    // leaving existing employees alone, and not skipping the bad row, blocks the import
    await page.getByLabel('Leave them as they are').check();
    await page.locator('.imp-bar', { hasText: '1 left as they are' }).waitFor();
    await page.getByLabel(/Skip this row and import the rest/).uncheck();
    assert.ok(await page.getByRole('button', { name: /Import 1 employee/ }).isDisabled());
    await page.getByLabel(/Skip this row and import the rest/).check();
    await shoot(page, 'import-errors');
    const tariq = (await api('GET', '/api/employees?size=500')).items.find(e => e.staff_id === 'NW-1001');
    await page.getByRole('button', { name: /Import 1 employee/ }).click();
    await page.locator('.imp-done', { hasText: '1 employee added' }).waitFor();
    const afterImp = (await api('GET', '/api/employees?size=500')).items;
    assert.ok(afterImp.some(e => e.staff_id === 'NW-2001'), 'the good row went in');
    assert.ok(!afterImp.some(e => e.staff_id === 'NW-2003'), 'the bad row was skipped');
    assert.equal(afterImp.find(e => e.staff_id === 'NW-1001').name, tariq.name, 'existing employee left alone');
    const good = await xlsx(path.join(tmp, 'employees-december.xlsx'), [
      ['Emp No', 'Full Name', 'Job', 'Project', 'Mobile', 'Safety Card Expiry', 'Remarks'],
      ['NW-2004', 'Ana Ruiz', 'Electrician', 'Harbor Tower', '555-0170', new Date(Date.UTC(2027, 2, 12)), 'Gate pass B'],
      ['NW-2002', 'Tariq Bell', 'Mason', 'Riverside Mall', '555-0171', null, null],
      ['NW-2003', 'Lena Fox', 'Driver', 'Airport Cargo', '555-0172', null, null],
    ]);
    await page.getByRole('button', { name: 'Import another file' }).click();
    await page.locator('#impFile').setInputFiles(good);
    await page.locator('.imp-row').first().waitFor();
    await page.getByLabel('Rostr field for Remarks').selectOption('skip');
    await page.getByRole('button', { name: 'Check rows →' }).click();
    await page.locator('.imp-tiles').waitFor();
    assert.equal(await page.locator('.imp-errors').count(), 0);
    await page.getByRole('button', { name: /Import 3 employees/ }).click();
    await page.locator('.imp-done', { hasText: '3 employees added' }).waitFor();
    const ana = (await api('GET', '/api/employees?size=500')).items.find(e => e.staff_id === 'NW-2004');
    assert.equal(ana.name, 'Ana Ruiz'); assert.equal(ana.custom.safety_card_expiry, '2027-03-12'); assert.equal(ana.position, 'Electrician');
    await shoot(page, 'import-done');

    // ---------------- Ctrl+K quick find ----------------
    await page.goto(base.href + '#/dashboard');
    await page.locator('.dx-hero').waitFor();
    await page.locator('#shareBtn').focus();
    await page.keyboard.press('Control+k');
    const input = page.getByRole('combobox', { name: 'Find an employee, site or screen' });
    await input.waitFor();
    assert.ok(await input.evaluate(e => e === document.activeElement));
    await input.fill('dan');
    await page.locator('.qk-list [role=option]', { hasText: 'Daniel Okafor' }).waitFor();
    assert.match(await page.locator('#qk0').innerText(), /Dan/);
    assert.equal(await input.getAttribute('aria-activedescendant'), 'qk0');
    await input.press('ArrowDown');
    assert.equal(await input.getAttribute('aria-activedescendant'), 'qk1');
    assert.equal(await page.locator('#qk1').getAttribute('aria-selected'), 'true');
    await input.press('ArrowUp');
    assert.equal(await input.getAttribute('aria-activedescendant'), 'qk0');
    await shoot(page, 'quick-find', { full: false });
    await input.fill('daniel okafor');
    await page.locator('#qk0', { hasText: 'Daniel Okafor' }).waitFor();
    await input.press('Enter');
    await page.getByRole('dialog', { name: 'Daniel Okafor' }).getByText('Timeline').waitFor();
    await page.keyboard.press('Escape');
    assert.equal(await page.evaluate(() => location.hash), '#/employees');
    // Esc closes and focus goes back
    await page.keyboard.press('Control+k');
    await input.waitFor();
    await input.fill('zzqx');
    await page.locator('.qk-empty', { hasText: 'Nothing matches “zzqx”' }).waitFor();
    await input.press('Escape');
    assert.equal(await page.locator('.qk-modal').count(), 0);
    // a site: the employees list filtered to it
    await page.keyboard.press('Control+k');
    await input.fill('harbor');
    await page.locator('.qk-list [role=option]', { hasText: 'Site · show its employees' }).waitFor();
    const n = await page.locator('.qk-list [role=option]', { hasText: 'Site · show its employees' }).getAttribute('data-n');
    for (let i = 0; i < Number(n); i++) await input.press('ArrowDown');
    await input.press('Enter');
    await page.waitForFunction(() => location.hash === '#/employees');
    const harbor = (await api('GET', '/api/sites?size=50')).items.find(s => s.name === 'Harbor Tower');
    await page.waitForFunction((id) => { const s = document.querySelector('[data-filter="site_id"]'); return s && s.value === String(id); }, harbor.id);
    // a screen
    await page.keyboard.press('Control+k');
    await input.fill('custom fields');
    await input.press('Enter');
    await page.locator('.ss-nav-btn.on', { hasText: 'Custom fields' }).waitFor();

    // ---------------- share today's report ----------------
    await page.goto(base.href + '#/dashboard');
    await page.locator('.dx-hero').waitFor();
    await page.getByRole('button', { name: 'Share' }).click();
    const bubble = page.locator('#shareText');
    const rep = await api('GET', '/api/report/day');
    await page.waitForFunction((t) => document.getElementById('shareText').textContent === t, rep.text);
    assert.match(rep.text, /^📊 Northwind Builders, /);
    assert.match(rep.text, /Harbor Tower \d+\/\d+/);
    await page.getByLabel('Names of absent people').check();
    await page.waitForFunction(() => /\nAbsent: /.test(document.getElementById('shareText').textContent));
    const shown = await bubble.textContent();
    await shoot(page, 'share', { full: false });
    await page.getByRole('button', { name: 'Copy as text' }).click();
    await toastSays(page, /Copied/);
    assert.equal((await page.evaluate(() => navigator.clipboard.readText())).replace(/\r\n/g, '\n'), shown); // Windows puts CRLF on the clipboard
    // Print: only the report text is printed
    await page.evaluate(() => { window.print = () => { window.__printed = document.querySelector('.print-only pre').textContent; }; });
    await page.getByRole('button', { name: 'Print' }).click();
    await page.emulateMedia({ media: 'print' });
    const printView = await page.evaluate(() => ({
      only: getComputedStyle(document.querySelector('.print-only')).display, app: getComputedStyle(document.getElementById('mainApp')).display,
      dlg: getComputedStyle(document.querySelector('.modal.active')).display,
    }));
    await page.emulateMedia({ media: 'screen' });
    assert.equal(await page.evaluate(() => window.__printed), shown);
    assert.deepEqual(printView, { only: 'block', app: 'none', dlg: 'none' });
    await dialog(page).getByRole('button', { name: 'Close' }).last().click();
    assert.equal(await dialog(page).count(), 0);

    // ---------------- other roles (last: the lock goes on, so the plain api() calls stop working) ----------------
    await api('POST', '/api/users', { username: 'omar.sup', full_name: 'Omar Haddad', role: 'supervisor', password: PASSWORD });
    await api('POST', '/api/users', { username: 'lina.view', full_name: 'Lina Berg', role: 'viewer', password: PASSWORD });
    await api('PUT', '/api/settings/lock', { lock: true, password: PASSWORD });
    for (const [username, role] of [['lina.view', 'viewer'], ['omar.sup', 'supervisor']]) {
      const ctx = await browser.newContext({ viewport: { width: 1280, height: 1000 }, deviceScaleFactor: 2 });
      const p = await setupPage(ctx, base);
      await p.goto(base.href);
      await p.getByLabel('Username').fill(username);
      await p.getByLabel('Password').fill(PASSWORD);
      await p.getByRole('button', { name: 'Sign In' }).click();
      await p.locator('#userRole', { hasText: cap(role) }).waitFor();
      await p.locator('.dx-hero').waitFor();
      assert.equal(await p.locator('.ux-setup').count(), 0, `${role}: no setup checklist`);
      await p.goto(base.href + '#/settings/fields'); // a manager section: falls back to their own password
      await p.locator('.ss-section-title', { hasText: 'Your password' }).waitFor();
      assert.equal(await p.locator('.ss-nav-btn').count(), 1, `${role}: one settings section`);
      await p.goto(base.href + '#/import');
      if (role === 'viewer') {
        await p.locator('.notice', { hasText: 'Importing changes employees' }).waitFor();
        assert.equal(await p.locator('#impFile').count(), 0);
        await p.goto(base.href + '#/settings');
        await p.locator('.ss-section-title', { hasText: 'Your password' }).waitFor();
        await checkPage(p, 'settings-viewer');
        await fullShot(p, path.join(OUT, '4d-settings-viewer-light.png'));
      } else {
        await p.locator('#impFile').setInputFiles(good);
        await p.locator('.imp-row').first().waitFor();
        assert.equal(await p.locator('option[value=new_field]').count(), 0, 'supervisor: no new fields');
      }
      await p.keyboard.press('Control+k');
      await p.getByRole('combobox', { name: 'Find an employee, site or screen' }).fill('settings');
      await p.locator('.qk-list [role=option]').first().waitFor();
      assert.deepEqual(await p.locator('.qk-list [role=option] .t').allInnerTexts(), ['Settings', 'Settings: Your password'], `${role}: only their own settings`);
      await ctx.close();
    }

    assert.deepEqual(problems, []);
    console.log('4d UI check passed. Shots:', fs.readdirSync(OUT).filter(f => f.startsWith('4d-')).join(', '));
  } finally {
    await browser.close();
    srv.server.closeAllConnections(); srv.server.close(); srv.app.close();
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5 });
  }
})().catch((e) => { console.error(e); process.exitCode = 1; });

function location(page) { return page.url(); }
function cap(s) { return s.charAt(0).toUpperCase() + s.slice(1); }
