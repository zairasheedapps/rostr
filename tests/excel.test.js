'use strict';
process.env.ROSTR_TODAY = '2026-03-10';
const h = require('./helpers');
const http = require('node:http');
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const ExcelJS = require('exceljs');
const { start } = require('../server/main');

const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
let srv, app, db, port;
before(async () => { ({ server: srv, app, port } = await start({ port: 0, dir: h.newDir() })); db = app.db; await h.setup(port); });
after(() => { srv.closeAllConnections(); srv.close(); app.close(); h.cleanup(); });

const req = (m, u, b) => h.call(port, m, u, b);
const ok = async (m, u, b, status = 200) => {
  const r = await req(m, u, b);
  assert.equal(r.status, status, `${m} ${u} -> ${r.status} ${JSON.stringify(r.json)}`);
  return r.json;
};

function download(url, headers = {}) {
  return new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port, path: url, headers, agent: false }, (res) => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
    }).on('error', reject);
  });
}
async function getBook(url) {
  const r = await download(url);
  assert.equal(r.status, 200, r.body.toString());
  assert.equal(r.headers['content-type'], XLSX);
  assert.match(r.headers['content-disposition'], /^attachment; filename="[A-Za-z0-9._-]+\.xlsx"$/);
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(r.body);
  return wb;
}
const grid = (ws) => { const out = []; ws.eachRow({ includeEmpty: true }, row => out.push(row.values.slice(1))); return out; };

async function makeFile(rows) {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Data');
  rows.forEach(r => ws.addRow(r));
  return Buffer.from(await wb.xlsx.writeBuffer()).toString('base64');
}

let seeded = false;
async function seed() {
  if (seeded) return;
  seeded = true;
  await ok('PUT', '/api/settings/calendar', { weekly_off_days: [5] });
  const a = await ok('POST', '/api/sites', { name: 'Alpha' }, 201);
  const b = await ok('POST', '/api/sites', { name: 'Beta' }, 201);
  for (const p of ['Cook', 'Driver']) await ok('POST', '/api/lists/positions', { value: p }, 201);
  await ok('POST', '/api/lists/shifts', { value: 'Day' }, 201);
  await ok('POST', '/api/lists/vendors', { value: 'Acme' }, 201);
  await ok('POST', '/api/fields/employee', { label: 'Hired score', type: 'number' }, 201);
  await ok('POST', '/api/fields/employee', { label: 'Secret', type: 'text', show_export: false }, 201);
  await ok('POST', '/api/fields/employee', { label: 'Visa expiry', type: 'date' }, 201);
  await ok('POST', '/api/fields/employee', { label: 'Has car', type: 'yesno' }, 201);
  const w = (o) => ok('POST', '/api/employees', o, 201);
  await w({ staff_id: '1001', name: 'Ann', site_id: a.id, position: 'Cook', shift: 'Day', vendor: 'Acme', joining_date: '2026-03-01',
    custom: { nationality: 'Peru', mobile: '0501234567', education: 'Diploma', hired_score: 7.5, visa_expiry: '2027-01-31', has_car: true, secret: 'x' } });
  await w({ staff_id: '1002', name: 'Bob', site_id: a.id, position: 'Driver', joining_date: '2026-03-01', custom: {} });
  await w({ staff_id: '1003', name: 'Cy', site_id: b.id, position: 'Cook', joining_date: '2026-03-20', custom: {} });
  await w({ staff_id: '1004', name: 'Dee', site_id: b.id, position: 'Cook', joining_date: '2026-01-01', status: 'resigned', last_working_date: '2026-03-02', custom: {} });
  await w({ staff_id: '1005', name: 'Eve', site_id: b.id, position: 'Cook', joining_date: '2026-01-01', status: 'resigned', last_working_date: '2026-02-20', custom: {} });
  // Ann (id 1): present 2, absent 3, leave 4-5. Bob (id 2): present 2.
  await ok('PATCH', '/api/attendance/1/2026-03-02', { status: 'present' });
  await ok('PATCH', '/api/attendance/1/2026-03-03', { status: 'absent', remark: 'sick' });
  await ok('PATCH', '/api/attendance/2/2026-03-02', { status: 'present' });
  await ok('POST', '/api/leaves', { employee_id: 1, type: 'Annual', from_date: '2026-03-04', to_date: '2026-03-05' }, 201);
}

const stripTimes = (items) => items.map(({ updated_at, ...r }) => r);

test('employees export: labels, show_export, real dates, round trip changes nothing', async () => {
  await seed();
  const wb = await getBook('/api/export/employees');
  const ws = wb.getWorksheet('Employees');
  const g = grid(ws);
  assert.deepEqual(g[0], ['Staff ID', 'Name', 'Status', 'Site', 'Position', 'Shift', 'Vendor', 'Joining date', 'Last working date',
    'Nationality', 'ID number', 'Sponsor / employer', 'Mobile', 'Email', 'Education', 'Hired score', 'Visa expiry', 'Has car']);
  assert.equal(g.length, 6);
  const ann = ws.getRow(2);
  assert.equal(ann.getCell(1).value, '1001');
  assert.ok(ann.getCell(8).value instanceof Date, 'joining date is a date cell');
  assert.equal(ann.getCell(8).value.toISOString().slice(0, 10), '2026-03-01');
  assert.equal(ann.getCell(3).value, 'Active');
  assert.equal(ann.getCell(4).value, 'Alpha');
  assert.equal(ann.getCell(13).value, '0501234567');
  assert.equal(ann.getCell(16).value, 7.5);
  assert.equal(ann.getCell(18).value, 'Yes');
  // filters work like the list
  const f = grid((await getBook('/api/export/employees?f.site_id=2')).getWorksheet('Employees'));
  assert.equal(f.length, 4);

  // round trip
  const before = stripTimes((await ok('GET', '/api/employees?size=100&includeDeleted=1')).items);
  const evBefore = db.prepare('SELECT COUNT(*) AS n FROM events').get().n;
  const file = (await download('/api/export/employees')).body.toString('base64');
  const pv = await ok('POST', '/api/import/employees/preview', { file });
  const res = await ok('POST', '/api/import/employees/commit', { file, mapping: pv.mapping, mode: 'upsert' });
  assert.deepEqual(res, { created: 0, updated: 5, existing: 5, kept: 0, skipped: 0, new_fields: [], new_list_values: [], new_sites: [], errors: [] });
  assert.deepEqual(stripTimes((await ok('GET', '/api/employees?size=100&includeDeleted=1')).items), before);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM events').get().n, evBefore);
});

test('export routes keep the Host guard', async () => {
  const r = await download('/api/export/employees', { host: 'evil.example' });
  assert.equal(r.status, 403);
});

test('month grid codes', async () => {
  await seed();
  const g = grid((await getBook('/api/export/month?month=2026-03')).getWorksheet('Month'));
  assert.equal(g[0].length, 4 + 31 + 3);
  assert.deepEqual(g[0].slice(0, 6), ['ID', 'Name', 'Site', 'Position', 1, 2]);
  const byId = Object.fromEntries(g.slice(1).map(r => [r[0], r]));
  assert.deepEqual(Object.keys(byId).sort(), ['1001', '1002', '1003', '1004']); // 1005 left before March
  const day = (r, d) => r[3 + d] || '';
  const ann = byId['1001'];
  assert.deepEqual([1, 2, 3, 4, 5, 6, 7].map(d => day(ann, d)), ['', 'P', 'A', 'L', 'L', 'O', '']);
  assert.deepEqual(ann.slice(35), [1, 1, 2]);
  const bob = byId['1002'];
  assert.deepEqual([1, 2, 6, 13].map(d => day(bob, d)), ['', 'P', 'O', 'O']); // 13 Mar is a Friday
  const cy = byId['1003'];
  assert.deepEqual([1, 19, 20, 21].map(d => day(cy, d)), ['', '', 'O', '']); // joined on Fri 20th: no code before, O on the off day
  const dee = byId['1004'];
  assert.deepEqual([1, 2, 3].map(d => day(dee, d)), ['', '', '']);
  assert.equal(day(dee, 6), ''); // Fri 6 Mar is past her last working day: no O
  await ok('GET', '/api/export/month?month=2026-13', undefined, 400);
  await ok('GET', '/api/export/month', undefined, 400);
});

test('daily, manpower and leaves exports', async () => {
  await seed();
  const d = await getBook('/api/export/daily?date=2026-03-03');
  const rows = grid(d.getWorksheet('Daily log'));
  assert.deepEqual(rows[0], ['Staff ID', 'Name', 'Site', 'Position', 'Shift', 'State', 'Remark']);
  const ann = rows.find(r => r[0] === '1001');
  assert.equal(ann[5], 'absent'); assert.equal(ann[6], 'sick');
  const sum = grid(d.getWorksheet('Summary'));
  assert.deepEqual(sum[0], ['Site', 'Total', 'Present', 'Absent', 'Leave']);
  assert.deepEqual(sum.find(r => r[0] === 'Alpha'), ['Alpha', 2, 0, 1, 0]);
  await ok('GET', '/api/export/daily?date=2026-12-01', undefined, 400);

  const m = await getBook('/api/export/manpower?date=2026-03-10');
  assert.deepEqual(m.worksheets.map(s => s.name), ['Manpower', 'Open slots']);
  const mp = grid(m.getWorksheet('Manpower'));
  assert.equal(mp[0][0], 'Site');
  assert.equal(mp[mp.length - 1][0], 'Total');
  const slots = grid(m.getWorksheet('Open slots'));
  assert.deepEqual(slots.slice(1).map(r => r[0]).sort(), ['1004', '1005']);

  const l = grid((await getBook('/api/export/leaves?from=2026-03-01&to=2026-03-31')).getWorksheet('Leaves'));
  assert.equal(l.length, 2);
  assert.equal(l[1][0], '1001'); assert.equal(l[1][2], 'Annual');
  assert.ok(l[1][3] instanceof Date);
  assert.equal(l[1][5], 2);
  await ok('GET', '/api/export/leaves?from=bad', undefined, 400);
});

test('formula injection: a value starting with = is a string cell', async () => {
  const evil = '=HYPERLINK("http://evil.example","x")';
  await ok('POST', '/api/employees', { staff_id: '9001', name: evil, custom: {} }, 201);
  const ws = (await getBook('/api/export/employees?q=9001')).getWorksheet('Employees');
  const cell = ws.getRow(2).getCell(2);
  assert.equal(cell.type, ExcelJS.ValueType.String);
  assert.equal(cell.value, evil);
  assert.equal(cell.formula, undefined);
  // the raw sheet xml has no formula element
  const JSZip = require('exceljs/node_modules/jszip');
  const zip = await JSZip.loadAsync((await download('/api/export/employees?q=9001')).body);
  assert.ok(!/<f[ >]/.test(await zip.file('xl/worksheets/sheet1.xml').async('string')));
  // and it survives an import unchanged
  const file = await makeFile([['Staff ID', 'Name'], ['9002', evil]]);
  await ok('POST', '/api/import/employees/commit', { file, mode: 'create', mapping: { 'Staff ID': { action: 'core', key: 'staff_id' }, Name: { action: 'core', key: 'name' } } });
  assert.equal((await ok('GET', '/api/employees?q=9002')).items[0].name, evil);
});

test('import preview suggests mappings and new field types', async () => {
  await seed();
  const many = Array.from({ length: 16 }, (_, i) => 'note ' + i);
  const rows = [['staff id', 'NAME', 'Nationality!', 'Hired On', 'Score', 'Grade', 'Remarks', 'Site', 'Blank']];
  for (let i = 0; i < 16; i++) rows.push([String(2000 + i), 'W' + i, 'Peru', new Date(Date.UTC(2026, 0, 1 + i)), i, i % 2 ? 'A' : 'B', many[i], 'Alpha', null]);
  const file = await makeFile(rows);
  const pv = await ok('POST', '/api/import/employees/preview', { file });
  assert.equal(pv.row_count, 16);
  assert.equal(pv.sample.length, 5);
  assert.equal(pv.sample[0].Name === undefined && pv.sample[0].NAME, 'W0');
  assert.equal(pv.sample[0]['Hired On'], '2026-01-01');
  assert.deepEqual(pv.mapping['staff id'], { action: 'core', key: 'staff_id' });
  assert.deepEqual(pv.mapping.NAME, { action: 'core', key: 'name' });
  assert.deepEqual(pv.mapping['Nationality!'], { action: 'custom', key: 'nationality' });
  assert.deepEqual(pv.mapping.Site, { action: 'core', key: 'site_id' });
  assert.deepEqual(pv.mapping['Hired On'], { action: 'new_field', suggested_type: 'date' });
  assert.deepEqual(pv.mapping.Score, { action: 'new_field', suggested_type: 'number' });
  assert.deepEqual(pv.mapping.Grade, { action: 'new_field', suggested_type: 'select' });
  assert.deepEqual(pv.mapping.Remarks, { action: 'new_field', suggested_type: 'text' });
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM employees WHERE staff_id LIKE '20%'").get().n, 0); // nothing stored
  const sheetPv = await ok('POST', '/api/import/employees/preview', { file, sheet: 'Data' });
  assert.equal(sheetPv.row_count, 16);
});

const count = () => ({
  employees: db.prepare('SELECT COUNT(*) AS n FROM employees').get().n,
  fields: db.prepare('SELECT COUNT(*) AS n FROM fields').get().n,
  sites: db.prepare('SELECT COUNT(*) AS n FROM sites').get().n,
  lists: db.prepare('SELECT COUNT(*) AS n FROM lists').get().n,
  events: db.prepare('SELECT COUNT(*) AS n FROM events').get().n,
});

test('import commit: one bad row rolls everything back and all errors are reported', async () => {
  await seed();
  const rows = [['Staff ID', 'Name', 'Site', 'Position', 'Rating', 'Joined'],
    ['3001', 'Good', 'Gamma', 'Welder', 5, new Date(Date.UTC(2026, 1, 1))],
    ['3002', '', 'Gamma', 'Welder', 4, null],            // row 3: name required
    ['3003', 'Also good', 'Delta', 'Painter', 3, null],
    ['3004', 'Bad date', 'Alpha', 'Cook', 2, 'not a date']]; // row 5
  const file = await makeFile(rows);
  const before = count();
  const mapping = { 'Staff ID': { action: 'core', key: 'staff_id' }, Name: { action: 'core', key: 'name' }, Site: { action: 'core', key: 'site_id' },
    Position: { action: 'core', key: 'position' }, Rating: { action: 'new_field', type: 'number' }, Joined: { action: 'core', key: 'joining_date' } };
  const r = await req('POST', '/api/import/employees/commit', { file, mapping, mode: 'create' });
  assert.equal(r.status, 400);
  assert.equal(r.json.code, 'import_errors');
  assert.deepEqual(r.json.errors.map(e => e.row), [3, 5]);
  assert.equal(r.json.errors[0].field, 'Name');
  assert.ok(r.json.errors.every(e => typeof e.message === 'string' && 'field' in e));
  assert.deepEqual(count(), before);
});

test('import commit: creates, upserts, adds fields, list values and sites; any script passes through', async () => {
  await seed();
  const cyr = 'Иван Петров', dev = 'राम कुमार', cjk = '王小明', site = '北京站';
  const rows = [['Staff ID', 'Name', 'Site', 'Position', 'Rating', 'Tier', 'Status'],
    ['4001', cyr, site, 'Welder', 5, 'gold', 'Active'],
    ['4002', dev, 'Alpha', 'Cook', 4, 'silver', 'resigned'],
    ['1002', cjk, 'alpha', 'driver', null, null, null]]; // upsert existing Bob; case-insensitive site and list match
  const file = await makeFile(rows);
  const mapping = { 'Staff ID': { action: 'core', key: 'staff_id' }, Name: { action: 'core', key: 'name' }, Site: { action: 'core', key: 'site_id' },
    Position: { action: 'core', key: 'position' }, Rating: { action: 'new_field', type: 'number' }, Tier: { action: 'new_field', type: 'select' }, Status: { action: 'core', key: 'status' } };
  const before = count();
  const r = await ok('POST', '/api/import/employees/commit', { file, mapping, mode: 'upsert' });
  assert.equal(r.created, 2); assert.equal(r.updated, 1);
  assert.deepEqual(r.new_fields.map(f => [f.key, f.type]), [['rating', 'number'], ['tier', 'select']]);
  assert.deepEqual(r.new_list_values, [{ list: 'positions', value: 'Welder' }]);
  assert.deepEqual(r.new_sites, [site]);
  assert.equal(count().employees, before.employees + 2);
  const items = (await ok('GET', '/api/employees?size=100')).items;
  const get = (id) => items.find(w => w.staff_id === id);
  assert.equal(get('4001').name, cyr);
  assert.equal(get('4002').name, dev);
  assert.equal(get('4002').status, 'resigned');
  assert.equal(get('1002').name, cjk);
  assert.equal(get('1002').position, 'Driver');
  assert.equal(get('4001').custom.rating, 5);
  assert.equal(get('4001').custom.tier, 'gold');
  assert.equal((await ok('GET', '/api/sites')).items.find(s => s.id === get('4001').site_id).name, site);
  // create mode refuses an existing staff id
  const again = await req('POST', '/api/import/employees/commit', { file: await makeFile([['Staff ID', 'Name'], ['4001', 'x']]),
    mapping: { 'Staff ID': { action: 'core', key: 'staff_id' }, Name: { action: 'core', key: 'name' } }, mode: 'create' });
  assert.equal(again.status, 400);
  assert.equal(again.json.errors[0].field, 'Staff ID');
});

test('import commit: dry run saves nothing, skip_bad_rows keeps good rows, add_only leaves existing employees', async () => {
  await seed();
  const rows = [['Emp No', 'Full Name', 'Project', 'Designation'],
    ['5001', 'Good One', 'New Yard', 'Rigger'],
    ['5002', '', 'Other Yard', 'Fitter'],          // row 3: no name; its new site and position must not stay
    ['1002', 'Bob Renamed', 'Alpha', 'Driver'],    // row 4: already in Rostr
    ['5001', 'Twice', 'Alpha', 'Driver']];         // row 5: same Staff ID twice in the file
  const file = await makeFile(rows);
  const pv = await ok('POST', '/api/import/employees/preview', { file });
  assert.deepEqual(Object.values(pv.mapping).map(m => m.key), ['staff_id', 'name', 'site_id', 'position']); // header aliases
  const before = count();
  const bob = (await ok('GET', '/api/employees?size=100')).items.find(e => e.staff_id === '1002').name;
  const dry = await ok('POST', '/api/import/employees/commit', { file, mapping: pv.mapping, mode: 'upsert', dry_run: true });
  assert.equal(dry.dry_run, true);
  assert.deepEqual([dry.created, dry.updated, dry.existing, dry.skipped], [1, 1, 1, 2]);
  assert.deepEqual(dry.errors.map(e => [e.row, e.field]), [[3, 'Full Name'], [5, 'Emp No']]);
  assert.match(dry.errors[1].message, /used twice in the file/);
  assert.equal(dry.errors[1].value, '5001');
  assert.deepEqual(dry.new_sites, ['New Yard']);
  assert.deepEqual(count(), before, 'dry run saves nothing');
  const keep = await ok('POST', '/api/import/employees/commit', { file, mapping: pv.mapping, mode: 'add_only', skip_bad_rows: true });
  assert.deepEqual([keep.created, keep.updated, keep.kept, keep.skipped], [1, 0, 1, 2]);
  const items = (await ok('GET', '/api/employees?size=100')).items;
  assert.equal(items.find(e => e.staff_id === '1002').name, bob);
  assert.equal(items.find(e => e.staff_id === '5001').name, 'Good One');
  assert.ok(!(await ok('GET', '/api/sites')).items.some(s => s.name === 'Other Yard'), 'a skipped row leaves no site behind');
});

test('import: bad files and bodies give 400, never 500; only import routes take big bodies', async () => {
  const mapping = {};
  for (const file of ['***not base64***', Buffer.from('hello world, not a zip').toString('base64'), Buffer.from('PK\x03\x04junkjunkjunk').toString('base64'), '', 5]) {
    for (const route of ['preview', 'commit']) {
      const r = await req('POST', `/api/import/employees/${route}`, { file, mapping, mode: 'create' });
      assert.equal(r.status, 400, `${route} ${String(file).slice(0, 12)} -> ${r.status}`);
    }
  }
  const good = await makeFile([['Staff ID'], ['1']]);
  assert.equal((await req('POST', '/api/import/employees/preview', { file: good, sheet: 'Nope' })).status, 400);
  assert.equal((await req('POST', '/api/import/employees/commit', { file: good, mapping: {}, mode: 'create' })).status, 400); // staff id not mapped
  assert.equal((await req('POST', '/api/import/employees/commit', { file: good, mapping: {}, mode: 'merge' })).status, 400);
  const big = 'A'.repeat(2 * 1024 * 1024);
  const r = await req('POST', '/api/import/employees/preview', { file: big });
  assert.equal(r.status, 400); assert.equal(r.json.code, 'bad_file');
  // Over the 1 MB limit the server answers 400 and drops the connection, so the client may see a reset.
  const other = await req('POST', '/api/employees', { staff_id: 'big', name: big }).catch(e => e);
  if (other instanceof Error) assert.match(other.code, /ECONNRESET|EPIPE/);
  else assert.equal(other.json.code, 'body_too_large');
  assert.equal((await req('GET', '/api/statuses')).status, 200);
});
