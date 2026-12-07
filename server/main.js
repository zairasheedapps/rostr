'use strict';
require('./warn'); // first, so node:sqlite's experimental warning is filtered
const http = require('node:http');
const { open } = require('./db');
const { createHandler } = require('./api');

// Listens on 127.0.0.1 only. port 0 = random (tests).
function start({ port = Number(process.env.PORT) || 8765, dir } = {}) {
  const db = open(dir);
  const server = http.createServer(createHandler(db, () => server.address().port));
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => resolve({ server, db, port: server.address().port }));
  });
}

if (require.main === module) {
  start().then(({ port }) => console.log(`Rostr listening on http://127.0.0.1:${port}`));
}

module.exports = { start };
