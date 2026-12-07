'use strict';
// Must load before node:sqlite: hides only its "experimental" warning, every other warning still prints.
process.removeAllListeners('warning');
process.on('warning', w => { if (!/SQLite is an experimental/.test(w.message)) console.warn(w); });
