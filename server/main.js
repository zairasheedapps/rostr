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

if (require.main === module) {
  start().then(({ port, app }) => {
    require('./updates').startTimer(app); // the update check runs in the real app only, never in tests
    console.log(`Rostr listening on http://127.0.0.1:${port}`);
  });
}

module.exports = { start };
