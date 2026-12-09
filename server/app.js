'use strict';
// The database holder. The router asks getDb() on every request, so restore, delete and (later) workspaces can swap the handle.
const { open } = require('./db');
const backup = require('./backup');
const updates = require('./updates');

function createApp({ dir, mode = process.env.ROSTR_MODE === 'hosted' ? 'hosted' : 'local' }) {
  const app = {
    dir, mode, timer: null,
    db: open(dir),
    getDb: () => app.db,
    // Stops the backup timer, closes the database, runs fn on the closed files, then reopens (and migrates) and restarts the timer.
    replace(fn) {
      backup.stopTimer(app);
      app.db.close();
      try { fn(); } finally { app.db = open(dir); backup.startTimer(app); }
    },
    close() { backup.stopTimer(app); updates.stopTimer(app); app.db.close(); },
  };
  updates.init(app);
  backup.autoIfDue(app);
  backup.startTimer(app);
  return app;
}

module.exports = { createApp };
