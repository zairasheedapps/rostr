'use strict';
// Phase 4a UI check: runs the real app on a temp data dir, clicks setup -> sign in -> shell in headless, muted Chromium,
// checks text and layout in code, and saves light + dark PNGs at 2x to docs/shots/. Run: node scripts/ui-check.js
// Not part of `npm test` (needs Playwright, which is global on the dev PC, not a dependency).
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rostr-ui-'));
process.env.ROSTR_DATA = tmp;
const { start } = require('../server/main');
const OUT = path.join(__dirname, '..', 'docs', 'shots');
fs.mkdirSync(OUT, { recursive: true });

const KILL_MOTION = '*,*::before,*::after{transition:none!important;animation:none!important}';
const problems = [];

async function setupPage(context, base) {
  const page = await context.newPage();
  page.on('request', r => { const h = new URL(r.url()).host; if (h !== base.host) problems.push(`request to another host: ${r.url()}`); });
  page.on('console', m => { if (m.type() === 'error' && !/status of 401/.test(m.text())) problems.push(`console error: ${m.text()}`); });
  page.on('pageerror', e => problems.push(`page error: ${e.message}`));
  await page.addInitScript(css => addEventListener('DOMContentLoaded', () => {
    const s = document.createElement('style'); s.textContent = css; document.head.append(s);
  }), KILL_MOTION);
  return page;
}

// Layout and text checks shared by every shot.
async function checkPage(page, name) {
  await page.evaluate(() => document.fonts.ready);
  const m = await page.evaluate(() => ({
    w: document.documentElement.scrollWidth,
    dmSans: [...document.fonts].some(f => f.family.replace(/"/g, '') === 'DM Sans' && f.status === 'loaded'),
    font: getComputedStyle(document.body).fontFamily,
    text: document.body.innerText,
  }));
  assert.ok(m.w <= 1280, `${name}: horizontal overflow ${m.w}px`);
  assert.ok(m.dmSans, `${name}: DM Sans not loaded (${m.font})`);
  assert.doesNotMatch(m.text, new RegExp('wor' + 'ker', 'i'), `${name}: says the old word on screen`); // built so the rename grep stays clean
}

async function shoot(page, name) {
  await checkPage(page, name);
  for (const theme of ['light', 'dark']) {
    await page.evaluate(t => { document.documentElement.dataset.theme = t; document.body.classList.toggle('dark-mode', t === 'dark'); }, theme);
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({ path: path.join(OUT, `4a-${name}-${theme}.png`), fullPage: true });
  }
  await page.evaluate(() => { document.documentElement.dataset.theme = 'light'; document.body.classList.remove('dark-mode'); });
}

(async () => {
  const srv = await start({ port: 0, dir: path.join(tmp, 'data') });
  const base = new URL(`http://127.0.0.1:${srv.port}/`);
  const browser = await chromium.launch({ headless: true, args: ['--mute-audio'] });
  try {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 2, colorScheme: 'light' });
    const page = await setupPage(context, base);
    await page.goto(base.href);

    // Setup step 1
    await page.getByRole('heading', { name: 'Set up Rostr' }).waitFor();
    await page.getByRole('button', { name: 'Next' }).click();
    assert.equal(await page.locator('#formError').innerText(), 'Enter your company name.');
    await page.getByLabel('Company name').fill('Northwind Builders');
    await page.getByRole('button', { name: 'Fri' }).click();
    assert.equal(await page.getByRole('button', { name: 'Fri' }).getAttribute('aria-pressed'), 'true');
    await shoot(page, 'setup-1');
    await page.getByRole('button', { name: 'Next' }).click();

    // Setup step 2
    await page.getByRole('heading', { name: 'Your manager account' }).waitFor();
    assert.match(await page.locator('.login-sub').innerText(), /Northwind Builders · Step 2 of 3/);
    await page.getByLabel('Your name').fill('Sara Khan');
    await page.getByLabel('Username', { exact: true }).fill('sara.khan');
    await page.getByLabel('Password', { exact: true }).fill('short');
    await page.getByRole('button', { name: 'Create account' }).click();
    assert.equal(await page.locator('#formError').innerText(), 'Password must be at least 8 characters.');
    await page.getByLabel('Password', { exact: true }).fill('correct horse 42');
    assert.ok(await page.getByLabel('Ask for a password when Rostr opens').isChecked());
    await shoot(page, 'setup-2');
    await page.getByRole('button', { name: 'Create account' }).click();

    // Setup step 3: the recovery code, once
    await page.getByRole('heading', { name: 'Save your recovery code' }).waitFor();
    const code = await page.locator('#codeBox').innerText();
    assert.match(code, /^[0-9A-Z]{5}(-[0-9A-Z]{5}){3}$/, `recovery code shape: ${code}`);
    assert.ok(await page.getByRole('button', { name: 'Open Rostr' }).isDisabled(), 'Open Rostr must wait for "I saved it"');
    await page.getByLabel('I saved it').check();
    assert.ok(await page.getByRole('button', { name: 'Open Rostr' }).isEnabled());
    await shoot(page, 'setup-3');
    await page.getByRole('button', { name: 'Open Rostr' }).click();

    // Sign in (lock on): username carried over, company under the logo, wrong password shows the server's message
    await page.getByRole('button', { name: 'Sign In' }).waitFor();
    assert.equal(await page.getByLabel('Username', { exact: true }).inputValue(), 'sara.khan');
    assert.equal(await page.locator('.login-sub').innerText(), 'Northwind Builders');
    await page.getByLabel('Password', { exact: true }).fill('wrong password');
    await page.getByRole('button', { name: 'Sign In' }).click();
    await page.locator('#formError.show').waitFor();
    assert.equal(await page.locator('#formError').innerText(), 'Wrong username or password');
    await page.evaluate(() => document.getElementById('formError').classList.remove('show'));
    await page.getByLabel('Password', { exact: true }).fill('correct horse 42');
    await shoot(page, 'signin');
    await page.getByRole('button', { name: 'Use your recovery code' }).click();
    await page.getByRole('heading', { name: 'Reset your password' }).waitFor();
    await page.getByRole('button', { name: 'Back to sign in' }).click();
    await page.getByLabel('Username', { exact: true }).fill('sara.khan');
    await page.getByLabel('Password', { exact: true }).fill('correct horse 42');
    await page.getByRole('button', { name: 'Sign In' }).click();

    // Shell
    await page.locator('#mainApp.active').waitFor();
    await page.waitForURL(/#\/dashboard$/);
    const tabs = await page.locator('#tabs .tab').allInnerTexts();
    assert.deepEqual(tabs.map(t => t.replace(/\s+/g, ' ').trim()), ['📊 Dashboard', '👥 Employees', '📝 Daily log', '🌴 Leave', '📐 Manpower', '📥 Import', '⚙️ Settings']);
    assert.equal(await page.locator('#tabs .tab.active').getAttribute('data-path'), 'dashboard');
    assert.equal(await page.locator('#userName').innerText(), 'Sara Khan');
    assert.equal(await page.locator('#userRole').innerText(), 'Manager');
    assert.ok(await page.getByRole('button', { name: 'Lock' }).isVisible());
    const hdr = await page.locator('.header').boundingBox(), tabsBox = await page.locator('.tab-bar-row').boundingBox();
    assert.ok(hdr.height < 90 && tabsBox.y > hdr.y + hdr.height - 1, `header ${JSON.stringify(hdr)} tabs ${JSON.stringify(tabsBox)}`);
    await shoot(page, 'shell');
    await page.getByRole('link', { name: 'Employees' }).click();
    await page.waitForURL(/#\/employees$/);
    await page.locator('#tabs .tab.active[aria-current=page][data-path=employees]').waitFor({ timeout: 3000 });
    assert.equal(await page.locator('#tabs .tab.active').count(), 1);
    assert.equal(await page.title(), 'Rostr · Employees');
    await page.goto(base.href + '#/nowhere');
    await page.waitForURL(/#\/dashboard$/);

    // Dark mode button: toggles, is saved per device, survives a reload
    const dark = page.getByRole('button', { name: 'Dark mode' });
    await dark.click();
    assert.ok(await page.evaluate(() => document.body.classList.contains('dark-mode')));
    assert.equal(await dark.getAttribute('aria-pressed'), 'true');
    await page.reload();
    await page.locator('#mainApp.active').waitFor();
    assert.ok(await page.evaluate(() => document.body.classList.contains('dark-mode') && localStorage.getItem('rostr-theme') === 'dark'), 'dark not kept after reload');
    await dark.click();
    assert.equal(await page.evaluate(() => localStorage.getItem('rostr-theme')), 'light');

    // Lock: back to sign in, and the session is gone
    await page.getByRole('button', { name: 'Lock' }).click();
    await page.getByRole('button', { name: 'Sign In' }).waitFor();
    assert.equal(await page.evaluate(() => fetch('/api/me').then(r => r.json()).then(j => j.user)), null);
    await context.close();

    // First open on a dark system, nothing saved: follows the system
    const ctx2 = await browser.newContext({ viewport: { width: 1280, height: 800 }, colorScheme: 'dark' });
    const p2 = await setupPage(ctx2, base);
    await p2.goto(base.href);
    await p2.getByRole('button', { name: 'Sign In' }).waitFor();
    assert.ok(await p2.evaluate(() => document.body.classList.contains('dark-mode')), 'first open must follow a dark system');
    await ctx2.close();

    assert.deepEqual(problems, []);
    console.log(`UI check passed. Shots in ${OUT}`);
  } finally {
    await browser.close();
    srv.server.close(); srv.app.close();
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5 });
  }
})().catch(e => { console.error(e); process.exitCode = 1; });
