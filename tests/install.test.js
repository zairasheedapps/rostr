'use strict';
// The Windows app wrapper: which action a start takes. The real install/uninstall/shortcuts are
// exercised by hand on the owner's PC (they write outside the project).
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const install = require('../server/install');

const elsewhere = path.join('D:', 'build', 'Rostr.exe');

test('install: --uninstall wins, a copied exe installs, the installed exe runs', () => {
  assert.equal(install.action({ argv: ['node', 'Rostr.exe', '--uninstall'], exe: install.INSTALLED_EXE }), 'uninstall');
  assert.equal(install.action({ argv: ['node', elsewhere], exe: elsewhere }), 'install');
  assert.equal(install.action({ argv: ['node', install.INSTALLED_EXE], exe: install.INSTALLED_EXE }), 'run');
  assert.match(install.INSTALLED_EXE, /Programs[\\/]Rostr[\\/]Rostr\.exe$/);
});

test('install: NO_INSTALL (dev, tests) never installs', () => {
  process.env.NO_INSTALL = '1';
  try { assert.equal(install.action({ argv: ['node', elsewhere], exe: elsewhere }), 'run'); } finally { delete process.env.NO_INSTALL; }
});

test('install: the Microsoft Store copy always just runs (the Store installs and removes it)', () => {
  process.env.ROSTR_STORE = '1';
  try {
    assert.equal(install.action({ argv: ['node', elsewhere], exe: elsewhere }), 'run');
    assert.equal(install.action({ argv: ['node', 'Rostr.exe', '--uninstall'], exe: elsewhere }), 'run');
  } finally { delete process.env.ROSTR_STORE; }
});

test('install: the installed path compares case-insensitively on Windows', () => {
  assert.equal(install.action({ argv: ['node'], exe: install.INSTALLED_EXE.toUpperCase() }), 'run');
});
