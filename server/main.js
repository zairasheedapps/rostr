'use strict';
require('./warn'); // first, so node:sqlite's experimental warning is filtered
const http = require('node:http');
const { createApp } = require('./app');
const { createHandler } = require('./api');

// Listens on 127.0.0.1 only. port 0 = random (tests). mode: 'local' (default) or 'hosted', else ROSTR_MODE.
function start({ port = Number(process.env.PORT) || 8765, dir = require('./db').dataDir(), mode } = {}) {
  const app = createApp({ dir, mode });
  const server = http.createServer(createHandler(app.getDb, () => server.address().port, app));
  return new Promise((resolve, reject) => {
    server.once('error', (e) => { app.close(); reject(e); });
    server.listen(port, '127.0.0.1', () => resolve({ server, app, port: server.address().port }));
  });
}

// The packaged Windows app: it installs itself on the first run, opens its window, and stays
// in the notification area while the window is closed, so no server is left running unseen.
function runApp() {
  let sea = false;
  try { sea = require('node:sea').isSea(); } catch { /* older node: not packaged */ }
  if (!sea) return false;
  const install = require('./install');
  const act = install.action();
  if (act === 'uninstall') { install.uninstall().then(() => process.exit(0), (e) => { install.showError(`Rostr could not be removed: ${e.message}`); process.exit(1); }); return true; }
  if (act === 'install') { install.install().then(() => process.exit(0), (e) => { install.showError(`Rostr could not install: ${e.message}`); process.exit(1); }); return true; }
  start().then(({ port, app }) => {
    require('./updates').startTimer(app); // the update check runs in the real app only, never in tests
    console.log(`Rostr listening on http://127.0.0.1:${port}`);
    install.tray(() => { app.close(); process.exit(0); });
    install.openWindow(`http://127.0.0.1:${port}/`);
  }).catch((e) => { install.showError(`Rostr could not start: ${e.message}`); process.exit(1); });
  return true;
}

if (require.main === module && !runApp()) start().then(({ port }) => console.log(`Rostr listening on http://127.0.0.1:${port}`));

module.exports = { start };
