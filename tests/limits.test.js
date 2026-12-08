'use strict';
const h = require('./helpers');
const zlib = require('node:zlib');
const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const ExcelJS = require('exceljs');
const { start } = require('../server/main');
const zip = require('../server/zip');
const limiter = require('../server/ratelimit');
const { call } = h;

let srv, app, port, admin;
before(async () => {
  ({ server: srv, app, port } = await start({ port: 0, dir: h.newDir() }));
  await h.setup(port, { lock: true });
  admin = await h.login(port);
});
after(() => { srv.closeAllConnections(); srv.close(); app.close(); h.cleanup(); });
beforeEach(() => limiter.reset());
const as = (hd, m, u, b) => call(port, m, u, b, hd);

function bulk(sql, rows) {
  const st = app.db.prepare(sql);
  app.db.exec('BEGIN');
  for (const r of rows) st.run(...r);
  app.db.exec('COMMIT');
}

test('record limits answer 409 limit_reached with the limit', async () => {
  const now = 'x';
  bulk('INSERT INTO employees (staff_id, name, created_at, updated_at) VALUES (?, ?, ?, ?)', Array.from({ length: 5000 }, (_, i) => ['L' + i, 'W', now, now]));
  let r = await as(admin, 'POST', '/api/employees', { staff_id: 'over', name: 'Over' });
  assert.equal(r.status, 409); assert.equal(r.json.code, 'limit_reached'); assert.equal(r.json.limit, 5000);
  app.db.prepare("UPDATE employees SET deleted_at = 'x' WHERE staff_id = 'L1'").run(); // a deleted employee frees a slot
  assert.equal((await as(admin, 'POST', '/api/employees', { staff_id: 'over', name: 'Over' })).status, 201);
  assert.equal((await as(admin, 'POST', '/api/employees/' + app.db.prepare("SELECT id FROM employees WHERE staff_id = 'L1'").get().id + '/restore')).json.code, 'limit_reached');

  bulk('INSERT INTO sites (name, created_at, updated_at) VALUES (?, ?, ?)', Array.from({ length: 500 }, (_, i) => ['S' + i, now, now]));
  r = await as(admin, 'POST', '/api/sites', { name: 'Over' });
  assert.deepEqual([r.status, r.json.code, r.json.limit], [409, 'limit_reached', 500]);

  const have = app.db.prepare("SELECT COUNT(*) n FROM fields WHERE entity = 'employee'").get().n;
  bulk("INSERT INTO fields (entity, key, label, type, sort, created_at, updated_at) VALUES ('employee', ?, ?, 'text', ?, 'x', 'x')",
    Array.from({ length: 100 - have }, (_, i) => ['k' + i, 'K' + i, 100 + i]));
  r = await as(admin, 'POST', '/api/fields/employee', { label: 'One too many', type: 'text' });
  assert.deepEqual([r.status, r.json.code, r.json.limit], [409, 'limit_reached', 100]);
  assert.equal((await as(admin, 'POST', '/api/fields/site', { label: 'Other entity', type: 'text' })).status, 201, 'the limit is per entity');

  bulk("INSERT INTO lists (list, value, sort) VALUES ('positions', ?, ?)", Array.from({ length: 500 }, (_, i) => ['P' + i, i]));
  r = await as(admin, 'POST', '/api/lists/positions', { value: 'Over' });
  assert.deepEqual([r.status, r.json.code, r.json.limit], [409, 'limit_reached', 500]);
  assert.equal((await as(admin, 'POST', '/api/lists/vendors', { value: 'Fine' })).status, 201);
});

// ---- crafted zips (standard library only) ----
// entries: { name, comp (the stored bytes), method, claim (uncompressed size written in the headers), flags }
function mk(entries, o = {}) {
  const parts = [], cds = [];
  let off = 0;
  for (const e of entries) {
    const nm = Buffer.from(e.name), method = e.method ?? 8, flags = e.flags ?? 0, claim = e.claim ?? 0;
    const l = Buffer.alloc(30);
    l.writeUInt32LE(0x04034b50, 0); l.writeUInt16LE(20, 4); l.writeUInt16LE(flags, 6); l.writeUInt16LE(method, 8);
    l.writeUInt32LE(e.comp.length, 18); l.writeUInt32LE(claim, 22); l.writeUInt16LE(nm.length, 26);
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(20, 4); l.copy(c, 6, 4, 30); c.writeUInt32LE(off, 42);
    parts.push(l, nm, e.comp); cds.push(c, nm);
    off += 30 + nm.length + e.comp.length;
  }
  const cd = Buffer.concat(cds);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(o.count ?? entries.length, 8); end.writeUInt16LE(o.count ?? entries.length, 10);
  end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(off + (o.cdDelta ?? 0), 16);
  const locator = o.locator ? Buffer.concat([Buffer.from([0x50, 0x4b, 0x06, 0x07]), Buffer.alloc(16)]) : Buffer.alloc(0);
  return Buffer.concat([...parts, cd, locator, end]);
}
const bomb = (mb) => zlib.deflateRawSync(Buffer.alloc(mb * 1024 * 1024));
const refused = (buf, why) => assert.throws(() => zip.read(buf), (e) => e.status === 400 && e.code === 'bad_file', why);

test('zip guard refuses zip bombs, too many entries, ZIP64, encryption, odd methods and damaged files', () => {
  const small = bomb(60); // 60 MB of zeros is about 60 KB
  assert.ok(small.length < 200000);
  refused(mk([{ name: 'a', comp: small, claim: 100 }]), 'header says 100 bytes, inflates to 60 MB (over the 50 MB cap)');
  refused(mk(['a', 'b', 'c'].map(n => ({ name: n, comp: bomb(40), claim: 10 }))), 'each entry is under 50 MB, the total passes 100 MB');
  refused(mk(Array.from({ length: 2001 }, (_, i) => ({ name: 'f' + i, comp: Buffer.alloc(0), method: 0 }))), '2001 entries');
  refused(mk([{ name: 'a', comp: Buffer.alloc(0), method: 0 }], { count: 0xffff }), 'zip64 count');
  refused(mk([{ name: 'a', comp: Buffer.alloc(0), method: 0 }], { locator: true }), 'zip64 locator');
  refused(mk([{ name: 'a', comp: Buffer.from('x'), method: 0, flags: 1 }]), 'encrypted');
  refused(mk([{ name: 'a', comp: Buffer.from('x'), method: 12 }]), 'bzip2');
  refused(mk([{ name: 'a', comp: Buffer.from('x'), method: 0 }], { cdDelta: 5000 }), 'directory offset past the end');
  refused(mk([{ name: 'a', comp: Buffer.from('x'), method: 0 }], { cdDelta: 3 }), 'directory offset misses the header');
  const good = mk([{ name: 'a', comp: Buffer.from('x'), method: 0 }]);
  refused(good.subarray(0, good.length - 30), 'truncated');
  refused(Buffer.from('PK\x03\x04 not really a zip at all'), 'no directory');
  refused(mk([{ name: 'a', comp: Buffer.from([0xff, 0xff, 0xff, 0xff]) }]), 'a corrupt deflate stream');
  assert.equal(zip.read(good)[0].data.toString(), 'x', 'a normal zip is read');
});

async function xlsx(rows) {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Data');
  rows.forEach(r => ws.addRow(r));
  return Buffer.from(await wb.xlsx.writeBuffer());
}

test('the guard accepts a normal xlsx and the import route refuses a bomb', async () => {
  const entries = zip.read(await xlsx([['Staff ID', 'Name'], ['1', 'A']]));
  assert.ok(entries.some(e => e.name === 'xl/workbook.xml'));
  const r = await as(admin, 'POST', '/api/import/employees/preview', { file: (await xlsx([['Staff ID', 'Name'], ['ok1', 'Fine']])).toString('base64') });
  assert.equal(r.status, 200);
  const b = await as(admin, 'POST', '/api/import/employees/preview', { file: mk([{ name: 'a', comp: bomb(60), claim: 1 }]).toString('base64') });
  assert.equal(b.status, 400); assert.equal(b.json.code, 'bad_file');
});

test('an import over 5000 rows is refused with 400', async () => {
  const rows = [['Staff ID', 'Name'], ...Array.from({ length: 5001 }, (_, i) => ['R' + i, 'Row'])];
  const file = (await xlsx(rows)).toString('base64');
  const r = await as(admin, 'POST', '/api/import/employees/preview', { file });
  assert.equal(r.status, 400); assert.match(r.json.error, /5000 rows/);
  const ok = await as(admin, 'POST', '/api/import/employees/preview', { file: (await xlsx(rows.slice(0, 5001))).toString('base64') });
  assert.equal(ok.status, 200, '5000 data rows plus the header is allowed');
});

test('a supervisor import that needs a new field, site or list value gets 400 needs_manager', async () => {
  app.db.exec("DELETE FROM events; DELETE FROM employees; DELETE FROM sites; DELETE FROM fields WHERE key LIKE 'k%' AND builtin = 0"); // back under the limits
  const mkUser = await as(admin, 'POST', '/api/users', { username: 'sup', full_name: 'Sup', role: 'supervisor', password: 'supervisor pass' });
  assert.equal(mkUser.status, 201);
  const sup = await h.login(port, 'sup', 'supervisor pass');
  const core = (k) => ({ action: 'core', key: k });
  const base = { 'Staff ID': core('staff_id'), Name: core('name') };
  // known to the system already, so a supervisor may use it
  await as(admin, 'POST', '/api/lists/shifts', { value: 'Day' });
  const known = await xlsx([['Staff ID', 'Name', 'Shift'], ['N1', 'Known', 'Day']]);
  const okRes = await as(sup, 'POST', '/api/import/employees/commit', { file: known.toString('base64'), mode: 'create', mapping: { ...base, Shift: core('shift') } });
  assert.equal(okRes.status, 200, JSON.stringify(okRes.json));
  assert.equal(okRes.json.created, 1);

  const cases = [
    ['new field', [['Staff ID', 'Name', 'Hobby'], ['N2', 'A', 'chess']], { ...base, Hobby: { action: 'new_field', type: 'text' } }, 'new_fields'],
    ['new site', [['Staff ID', 'Name', 'Site'], ['N3', 'B', 'Brand New Site']], { ...base, Site: core('site_id') }, 'new_sites'],
    ['new list value', [['Staff ID', 'Name', 'Shift'], ['N4', 'C', 'Graveyard']], { ...base, Shift: core('shift') }, 'new_list_values'],
  ];
  for (const [label, rows, mapping, key] of cases) {
    const file = (await xlsx(rows)).toString('base64');
    const r = await as(sup, 'POST', '/api/import/employees/commit', { file, mode: 'create', mapping });
    assert.equal(r.status, 400, label);
    assert.equal(r.json.code, 'needs_manager');
    assert.ok(r.json.needs[key].length === 1, label);
    assert.equal((await as(admin, 'GET', `/api/employees?q=${rows[1][0]}`)).json.total, 0, 'nothing was imported: ' + label);
    const created = { new_fields: "SELECT COUNT(*) n FROM fields WHERE key = 'hobby'", new_sites: "SELECT COUNT(*) n FROM sites WHERE name = 'Brand New Site'",
      new_list_values: "SELECT COUNT(*) n FROM lists WHERE value = 'Graveyard'" }[key];
    assert.equal(app.db.prepare(created).get().n, 0, 'rolled back: ' + label);
    const m = await as(admin, 'POST', '/api/import/employees/commit', { file, mode: 'create', mapping });
    assert.equal(m.status, 200, `a manager may: ${label} ${JSON.stringify(m.json)}`);
  }
});
