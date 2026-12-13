'use strict';
// The Microsoft Store copy runs from WindowsApps: the Store installs, updates and removes Rostr,
// so Rostr never installs itself or swaps its own exe there. ROSTR_STORE=1/0 overrides the guess
// (tests, and trying a Store build by hand).
const isStore = (exe = process.execPath) => {
  if (process.env.ROSTR_STORE === '1') return true;
  if (process.env.ROSTR_STORE === '0') return false;
  return process.platform === 'win32' && /\\WindowsApps\\/i.test(exe);
};

module.exports = { isStore };
