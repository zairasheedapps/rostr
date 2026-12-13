'use strict';
// Update notice UI check, against a local HTTPS mock feed (self-signed test certificate in tests/fixtures, trusted only
// by this run). Headless, muted Chromium. Walks: banner -> Later -> Update -> downloading -> ready -> show the file;
// required sheet (no close) -> SHA-256 mismatch -> error -> closable; Settings > Updates off switch; "what's new".
// Checks each step in code and saves light + dark PNGs at 2x to docs/shots/upd-*.png.
// Run: node scripts/ui-check-updates.js. Not part of `npm test` (needs Playwright, global on the dev PC).
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const https = require('node:https');
const crypto = require('node:crypto');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rostr-uiupd-'));
process.env.ROSTR_DATA = tmp;
const { start } = require('../server/main');
const OUT = path.join(__dirname, '..', 'docs', 'shots');
fs.mkdirSync(OUT, { recursive: true });
const FIX = path.join(__dirname, '..', 'tests', 'fixtures');
const CA = fs.readFileSync(path.join(FIX, 'update-ca.pem'));
const EXE = crypto.randomBytes(4 * 1024 * 1024);
const SHA = crypto.createHash('sha256').update(EXE).digest('hex');
const problems = [];
let feed;

(async () => {
  const mock = https.createServer({ key: fs.readFileSync(path.join(FIX, 'update-key.pem')), cert: CA }, (req, res) => {
    if (req.url === '/feed.json') { res.writeHead(200, { 'content-type': 'application/json' }); return res.end(JSON.stringify(feed)); }
    if (req.url === '/file.exe') { // slow, so the downloading step can be seen
      res.writeHead(200);
      let i = 0; const step = EXE.length / 40;
      const t = setInterval(() => { res.write(EXE.subarray(i * step, (i + 1) * step)); if (++i === 40) { clearInterval(t); res.end(); } }, 60);
      return;
    }
    res.writeHead(404); res.end();
  });
  await new Promise(r => mock.listen(0, '127.0.0.1', r));
  const mbase = `https://127.0.0.1:${mock.address().port}`;
  const good = (o = {}) => ({ version: '0.2.0', minimum_version: '0.0.1', notes: ['Week view for leave, so you see who is off at a glance', 'Import reads more Excel date formats', 'Fixes employee photos that did not save on some PCs'],
    url: `${mbase}/file.exe`, sha256: SHA, size: EXE.length, page: `${mbase}/page`, ...o });

  const { server, app, port } = await start({ port: 0, dir: path.join(tmp, 'data') });
  app.updates.ca = CA; // test-only trust for the mock; production code has no http: bypass
  app.updates.spawn = () => ({ unref() {} });
  app.updates.exit = () => {};
  const base = `http://127.0.0.1:${port}`;
  const post = (u, b) => fetch(base + u, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b || {}) }).then(r => r.json());
  const put = (u, b) => fetch(base + u, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) }).then(r => r.json());
  await post('/api/setup', { company_name: 'Northwind Build', weekly_off_days: [5], admin: { username: 'sara', full_name: 'Sara Khan', password: 'northwind-demo-1' }, lock: false });
  await put('/api/settings/updates', { feed_url: `${mbase}/feed.json` });
  const reset = () => Object.assign(app.updates, { latest: null, later: false, failed: false, required_closed: false, dl: { phase: 'idle' }, whats_new: null });

  const browser = await chromium.launch({ headless: true, args: ['--mute-audio'] });
  const page = await (await browser.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 2 })).newPage();
  page.on('console', m => { if (m.type() === 'error' && !/status of 40[09]/.test(m.text())) problems.push(`console error: ${m.text()}`); });
  page.on('pageerror', e => problems.push(`page error: ${e.message}`));
  page.on('request', r => { if (new URL(r.url()).host !== `127.0.0.1:${port}` && !r.url().startsWith('data:')) problems.push(`request to another host: ${r.url()}`); });
  await page.addInitScript(() => addEventListener('DOMContentLoaded', () => {
    const s = document.createElement('style'); s.textContent = '*,*::before,*::after{transition:none!important;animation:none!important}'; document.head.append(s);
  }));
  page.setDefaultTimeout(10000);
  const open = async (hash = '#/dashboard') => { await page.goto(base + '/' + hash); await page.reload(); /* a same-page hash goto would not reload */ await page.waitForSelector('#tabs .tab'); await page.waitForTimeout(300); };
  async function shot(name) {
    await page.evaluate(() => document.fonts.ready);
    const w = await page.evaluate(() => document.documentElement.scrollWidth);
    if (w > 1280) problems.push(`${name}: page is ${w}px wide`);
    for (const dark of [false, true]) {
      await page.evaluate(d => setDark(d), dark);
      await page.screenshot({ path: path.join(OUT, `upd-${name}-${dark ? 'dark' : 'light'}.png`) });
    }
    await page.evaluate(() => setDark(false));
  }
  const txt = () => page.evaluate(() => document.body.innerText);

  // 1. Available: banner with notes, Later hides it
  reset(); feed = good();
  await post('/api/updates/check');
  await open();
  await page.waitForSelector('.upd-banner');
  assert.match(await txt(), /Rostr 0\.2\.0 is ready/);
  assert.match(await txt(), /Week view for leave/);
  await shot('available');
  await page.click('[data-upd="later"]');
  await page.waitForFunction(() => !document.querySelector('.upd-banner'));
  await open('#/employees');
  assert.equal(await page.$('.upd-banner'), null, 'Later lasts until restart');

  // 2. Update: downloading -> ready -> show the file (dev run is not a packaged exe)
  app.updates.later = false;
  await open();
  await page.click('[data-upd="update"]');
  await page.waitForFunction(() => /Downloading/.test(document.querySelector('.upd-sheet')?.innerText || '') && document.querySelector('.upd-bar span'));
  await page.waitForFunction(() => parseInt(document.querySelector('.upd-bar span').style.width) >= 25);
  assert.match(await txt(), /Backup saved/);
  assert.match(await txt(), /pre-update\.db/);
  await shot('downloading');
  await page.waitForSelector('h2:has-text("is ready to install")', { timeout: 20000 });
  assert.match(await txt(), /File checked/);
  assert.ok(await page.$('button:has-text("Show the file")'), 'not packaged: offers the file');
  await shot('ready');
  await page.click('[data-upd="install"]');
  await page.waitForSelector('.upd-path');
  assert.match(await page.textContent('.upd-path'), /Rostr-0\.2\.0\.exe$/);
  await page.click('.modal-footer [data-upd="close"]');

  // 3. Required + SHA-256 mismatch: no close until an attempt fails, then the error, then closable
  reset(); feed = good({ minimum_version: '0.2.0', required_reason: 'Rostr 0.1.0 has a security problem in how it checks sign-ins. Rostr 0.2.0 fixes it.', sha256: 'f'.repeat(64) });
  await post('/api/updates/check');
  await open();
  await page.waitForSelector('.upd-sheet .upd-why');
  assert.equal(await page.$('.upd-sheet .modal-close-btn'), null, 'required sheet has no close button');
  await page.keyboard.press('Escape');
  assert.ok(await page.$('.upd-sheet .upd-why'), 'Esc does not close the required sheet');
  await shot('required');
  await page.click('[data-upd="update"]');
  await page.waitForSelector('text=File check failed', { timeout: 20000 });
  assert.match(await txt(), /Nothing was installed/);
  await shot('error');
  await page.click('.modal-footer [data-upd="close"]');
  await page.waitForSelector('[data-upd="close-required"]');
  assert.ok(await page.$('a:has-text("Open release page")'));
  await page.click('[data-upd="close-required"]');
  await page.waitForFunction(() => !document.querySelector('.upd-sheet'));

  // 4. Settings > Updates: version, status, off switch, feed
  reset(); feed = good();
  await post('/api/updates/check');
  app.updates.later = true;
  await open('#/settings/updates');
  await page.waitForSelector('#updSettings');
  assert.match(await txt(), /Rostr 0\.1\.0/);
  assert.match(await txt(), /Rostr 0\.2\.0 is available/);
  assert.match(await txt(), /Sends only the Rostr version number/);
  await shot('settings');
  await page.click('#updSettings .toggle-label');
  await page.waitForFunction(async () => (await (await fetch('/api/updates')).json()).auto === false);
  assert.equal(await page.isChecked('#updAuto'), false);
  await page.fill('#updFeed', 'http://example.com/feed.json');
  await page.click('#updFeedSave');
  await page.waitForSelector('.toast.error');
  await page.click('#updSettings .toggle-label');

  // 5. What's new after an update
  reset(); app.updates.whats_new = { version: '0.1.0', notes: ['The first release of Rostr.'] };
  await open();
  await page.waitForSelector('text=Rostr was updated to 0.1.0');
  await shot('whats-new');
  await page.click('[data-upd="gotit"]');
  await page.waitForFunction(() => !document.querySelector('.upd-banner'));

  // 6. The Microsoft Store copy: no Update button, the required sheet can close, Settings points at the Store
  process.env.ROSTR_STORE = '1';
  reset(); feed = good();
  await post('/api/updates/check');
  await open();
  await page.waitForSelector('.upd-banner');
  assert.match(await txt(), /The Microsoft Store installs it\./);
  assert.equal(await page.$('[data-upd="update"]'), null, 'no Update button in the Store copy');
  assert.ok(await page.$('a:has-text("Release notes")'));
  await shot('store-available');
  reset(); feed = good({ minimum_version: '0.2.0' });
  await post('/api/updates/check');
  await open();
  await page.waitForSelector('.upd-sheet .upd-why');
  assert.match(await txt(), /Updates come from the Microsoft Store\./);
  await page.click('[data-upd="close-required"]');
  await page.waitForFunction(() => !document.querySelector('.upd-sheet'));
  await open('#/settings/updates');
  await page.waitForSelector('#updSettings');
  assert.match(await txt(), /The Microsoft Store keeps Rostr up to date\./);
  assert.equal(await page.$('#updCheck'), null, 'no Check now in the Store copy');
  await shot('store-settings');
  delete process.env.ROSTR_STORE;

  await browser.close();
  server.closeAllConnections(); server.close(); mock.close(); app.close();
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5 });
  if (problems.length) { console.error('PROBLEMS:\n' + problems.join('\n')); process.exit(1); }
  console.log('update UI check passed; shots in docs/shots/upd-*.png');
})().catch((e) => { console.error(e); process.exit(1); });
