'use strict';
// Runs the built dist/Rostr.exe on a temp data folder and walks setup -> shell in headless Chromium,
// to prove the packaged exe serves its page and works end to end. Run: node scripts/exe-check.js (after npm run build)
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { chromium } = require('playwright');

const EXE = path.join(__dirname, '..', 'dist', 'Rostr.exe');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rostr-exe-'));
const PORT = 8798;

(async () => {
  assert.ok(fs.existsSync(EXE), 'build first: npm run build');
  const exe = spawn(EXE, [], { env: { ...process.env, NO_INSTALL: '1', ROSTR_DATA: tmp, PORT: String(PORT) }, stdio: 'ignore', windowsHide: true });
  const base = new URL(`http://127.0.0.1:${PORT}/`);
  const errors = [];
  const browser = await chromium.launch({ headless: true, args: ['--mute-audio'] });
  try {
    const page = await (await browser.newContext({ viewport: { width: 1280, height: 800 } })).newPage();
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
    for (let i = 0; ; i++) {
      try { await page.goto(base.href); break; } catch (e) { if (i > 30) throw e; await new Promise((r) => setTimeout(r, 500)); }
    }
    await page.getByRole('heading', { name: 'Set up Rostr' }).waitFor();
    await page.getByRole('button', { name: 'Next' }).click();
    await page.getByLabel('Company name').fill('Exe Check Ltd');
    await page.getByRole('button', { name: 'Next' }).click();
    await page.getByLabel('Your name').fill('Sara Khan');
    await page.getByLabel('Username', { exact: true }).fill('sara.khan');
    await page.getByLabel('Password', { exact: true }).fill('Rostr-test-pass-123');
    await page.getByRole('button', { name: 'Create account' }).click();
    // Step 3: the recovery code, shown once
    await page.getByRole('heading', { name: 'Save your recovery code' }).waitFor();
    assert.match(await page.locator('#codeBox').innerText(), /^[0-9A-Z]{5}(-[0-9A-Z]{5}){3}$/);
    await page.getByLabel('I saved it').check();
    await page.getByRole('button', { name: 'Open Rostr' }).click();
    // The lock is on: sign in with the new account
    await page.getByRole('button', { name: 'Sign In' }).waitFor();
    await page.getByLabel('Password', { exact: true }).fill('Rostr-test-pass-123');
    await page.getByRole('button', { name: 'Sign In' }).click();
    await page.getByRole('navigation', { name: 'Main' }).waitFor();
    const tabs = await page.locator('#tabs').innerText();
    assert.match(tabs, /Dashboard/);
    assert.match(await page.title(), /^Rostr/);
    // the font really loaded from the exe's assets
    assert.ok(await page.evaluate(() => document.fonts.check('16px "DM Sans"')), 'DM Sans did not load');
    assert.deepEqual(errors, []);
    console.log('exe check: PASS (setup, shell, tabs, font; no page errors)');
  } finally {
    await browser.close();
    exe.kill();
    await new Promise((r) => setTimeout(r, 500));
    fs.rmSync(tmp, { recursive: true, force: true });
  }
})().catch((e) => { console.error(e); process.exit(1); });
