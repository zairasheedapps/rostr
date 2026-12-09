'use strict';
// Employee import from xlsx: preview (suggest a mapping, store nothing), then commit in one transaction.
// commit with dry_run reports what would happen and rolls everything back; skip_bad_rows saves the good rows only.
const ExcelJS = require('exceljs');
const { httpError, TYPES } = require('./validate');
const { tx } = require('./db');
const fields = require('./fields');
const records = require('./records');
const lists = require('./lists');
const { XLSX_CORE } = require('./export');
const zip = require('./zip');

const bad = (m, code = 'invalid_value') => httpError(400, code, m);
const MAX_BYTES = 10 * 1024 * 1024;
const MAX_ROWS = 5000;
const LIST_OF = { status: null, position: 'positions', shift: 'shifts', vendor: 'vendors' };
const norm = (s) => String(s).toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
// Common header names for the core fields, so "Emp No" or "Designation" match without a pick (compared after norm).
const ALIASES = {
  staff_id: ['empno', 'empid', 'employeeid', 'employeeno', 'employeenumber', 'staffno', 'staffnumber', 'badge', 'badgeno', 'badgenumber', 'id', 'idno', 'iqama', 'code', 'empcode', 'employeecode'],
  name: ['fullname', 'employeename', 'empname', 'staffname', 'name'],
  status: ['employeestatus', 'state'],
  site_id: ['site', 'sitename', 'project', 'projectname', 'location', 'worksite', 'branch'],
  position: ['designation', 'job', 'jobtitle', 'title', 'role', 'trade', 'profession'],
  shift: ['shifts', 'workshift'],
  vendor: ['supplier', 'agency', 'contractor', 'subcontractor'],
  joining_date: ['doj', 'dateofjoining', 'joindate', 'joiningdate', 'joined', 'hiredate', 'startdate'],
  last_working_date: ['lwd', 'lastday', 'lastworkingday', 'exitdate', 'enddate', 'leavingdate'],
};

// ---- reading the file ----

async function loadSheet(b) {
  if (typeof b.file !== 'string' || !b.file) throw bad('file must be the xlsx file as base64 text', 'bad_file');
  const text = b.file.replace(/\s/g, '');
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(text) || text.length % 4 === 1) throw bad('file is not valid base64', 'bad_file');
  const buf = Buffer.from(text, 'base64');
  if (buf.length > MAX_BYTES) throw bad('file is larger than 10 MB', 'bad_file');
  if (buf.length < 4 || buf.toString('latin1', 0, 2) !== 'PK') throw bad('file is not an xlsx file', 'bad_file');
  zip.read(buf); // refuses zip bombs, zip64, encryption and damaged files before exceljs sees them
  const wb = new ExcelJS.Workbook();
  try { await wb.xlsx.load(buf); } catch { throw bad('file is not an xlsx file', 'bad_file'); }
  if (b.sheet !== undefined && typeof b.sheet !== 'string') throw bad('sheet must be a sheet name');
  const ws = b.sheet === undefined ? wb.worksheets[0] : wb.worksheets.find(s => s.name === b.sheet);
  if (!ws) throw bad(b.sheet === undefined ? 'the file has no sheets' : `no sheet named "${b.sheet}"`, 'bad_file');
  return ws;
}

// A plain value: string (trimmed, empty is null), number, boolean, Date or null. Formulas are read as their stored result, never run.
function plain(v) {
  if (v === null || v === undefined) return null;
  if (typeof v === 'object' && !(v instanceof Date)) {
    if ('result' in v) return plain(v.result);
    if (Array.isArray(v.richText)) return plain(v.richText.map(t => t.text).join(''));
    if ('text' in v) return plain(v.text);
    return null; // errors and anything unknown
  }
  if (typeof v === 'string') return v.trim() === '' ? null : v.trim();
  return v;
}

// { headers: [{ col, text }], rows: [{ n, values: Map(header -> plain value) }] }
function readRows(ws) {
  const headers = [];
  ws.getRow(1).eachCell({ includeEmpty: false }, (cell, col) => {
    const text = plain(cell.value);
    if (text !== null) headers.push({ col, text: String(text) });
  });
  if (!headers.length) throw bad('row 1 has no headers', 'bad_file');
  if (new Set(headers.map(h => h.text)).size !== headers.length) throw bad('two columns have the same header', 'bad_file');
  const rows = [];
  ws.eachRow({ includeEmpty: false }, (row, n) => {
    if (n === 1) return;
    const values = new Map(headers.map(h => [h.text, plain(row.getCell(h.col).value)]));
    if ([...values.values()].some(v => v !== null)) rows.push({ n, values });
    if (rows.length > MAX_ROWS) throw bad(`the file has more than ${MAX_ROWS} rows`, 'bad_file');
  });
  return { headers, rows };
}

const display = (v) => (v instanceof Date ? v.toISOString().slice(0, 10) : v);

// ---- preview ----

function guessType(values) {
  const vs = values.filter(v => v !== null);
  if (!vs.length) return 'text';
  if (vs.every(v => v instanceof Date)) return 'date';
  if (vs.every(v => typeof v === 'number')) return 'number';
  const distinct = new Set(vs.map(String));
  if (vs.every(v => typeof v === 'string' && v.length <= 100) && distinct.size <= 15) return 'select';
  return 'text';
}

// Core fields (those that round-trip) and active custom fields, with the labels the user sees.
function targets(db) {
  const schema = fields.schema(db, 'employee');
  return [
    ...XLSX_CORE.map(k => { const d = schema.core.find(x => x.key === k); return { action: 'core', key: k, label: d.label }; }),
    ...schema.custom.map(f => ({ action: 'custom', key: f.key, label: f.label })),
  ];
}

async function preview(db, b) {
  const { headers, rows } = readRows(await loadSheet(b));
  const all = targets(db);
  const find = (h) => all.find(t => norm(t.label) === norm(h) || norm(t.key) === norm(h)) // label or key, core before custom
    || all.find(t => t.action === 'core' && (ALIASES[t.key] || []).includes(norm(h)));
  const mapping = new Map(headers.map(({ text }) => {
    const t = find(text);
    if (t) return [text, { action: t.action, key: t.key }];
    return [text, { action: 'new_field', suggested_type: guessType(rows.map(r => r.values.get(text))) }];
  }));
  return {
    headers: headers.map(h => h.text),
    mapping: Object.fromEntries(mapping),
    sample: rows.slice(0, 5).map(r => Object.fromEntries([...r.values].map(([k, v]) => [k, display(v)]))),
    row_count: rows.length,
  };
}

// ---- commit ----

const asText = (v) => (typeof v === 'string' ? v : v instanceof Date ? display(v) : String(v));

// Turns a cell into the value the records layer expects; throws a plain Error with the message for the row.
function convert(type, v) {
  switch (type) {
    case 'number': {
      const n = typeof v === 'number' ? v : typeof v === 'string' ? Number(v) : NaN;
      if (!Number.isFinite(n)) throw new Error('a number is needed');
      return n;
    }
    case 'date':
      if (v instanceof Date) return display(v);
      if (typeof v === 'string') return v;
      throw new Error('a date is needed');
    case 'yesno': {
      const s = String(v).toLowerCase();
      if (v === true || ['yes', 'true', '1', 'y'].includes(s)) return true;
      if (v === false || ['no', 'false', '0', 'n'].includes(s)) return false;
      throw new Error('yes or no is needed');
    }
    default: return asText(v);
  }
}

async function commit(db, b, { canCreate = true } = {}) {
  // create: an existing Staff ID is a problem row; upsert: update that employee; add_only: leave that employee as it is
  if (!['create', 'upsert', 'add_only'].includes(b.mode)) throw bad('mode must be create, upsert or add_only');
  const dry = b.dry_run === true, skipBad = b.skip_bad_rows === true;
  if (b.mapping === null || typeof b.mapping !== 'object' || Array.isArray(b.mapping)) throw bad('mapping must be an object');
  const { headers, rows } = readRows(await loadSheet(b));
  const choices = targets(db);
  const maps = []; // one entry per mapped header
  const used = new Set();
  for (const { text } of headers) {
    const m = Object.hasOwn(b.mapping, text) ? b.mapping[text] : { action: 'skip' };
    if (m === null || typeof m !== 'object') throw bad(`mapping for "${text}" must be an object`);
    if (m.action === 'skip') continue;
    let t;
    if (m.action === 'core' || m.action === 'custom') {
      t = choices.find(k => k.action === m.action && k.key === m.key);
      if (!t) throw bad(`mapping for "${text}": unknown ${m.action} field`);
    } else if (m.action === 'new_field') {
      const type = m.type ?? m.suggested_type;
      if (!TYPES.includes(type) || type === 'file') throw bad(`mapping for "${text}": unknown type`);
      const label = m.label === undefined ? text : m.label;
      t = { action: 'new_field', type, label, options: type === 'select' ? m.options : undefined };
    } else throw bad(`mapping for "${text}": unknown action`);
    const id = t.action + ':' + (t.key ?? norm(t.label));
    if (used.has(id)) throw bad(`two columns map to the same field "${t.label}"`);
    used.add(id);
    maps.push({ header: text, ...t });
  }
  if (!maps.some(m => m.action === 'core' && m.key === 'staff_id')) throw bad('the Staff ID column must be mapped');
  const staff = maps.find(m => m.action === 'core' && m.key === 'staff_id').header;

  const DRY = {}; // thrown to roll back a dry run
  try { return tx(db, () => {
    const out = { created: 0, updated: 0, existing: 0, kept: 0, skipped: 0, new_fields: [], new_list_values: [], new_sites: [] };
    for (const m of maps) {
      if (m.action !== 'new_field') continue;
      const spec = { label: m.label, type: m.type };
      if (m.type === 'select') {
        spec.options = m.options ?? [...new Set(rows.map(r => r.values.get(m.header)).filter(v => v !== null).map(asText))];
      }
      const f = fields.create(db, 'employee', spec);
      Object.assign(m, { action: 'custom', key: f.key, label: f.label });
      out.new_fields.push({ key: f.key, label: f.label, type: f.type });
    }

    const typeOf = new Map([...fields.schema(db, 'employee').core, ...fields.schema(db, 'employee').custom].map(d => [d.key, d.type]));
    const statuses = db.prepare('SELECT value, label FROM statuses').all();
    const sites = new Map();
    const loadSites = () => { sites.clear(); for (const r of db.prepare('SELECT id, name FROM sites WHERE deleted_at IS NULL').all()) sites.set(r.name.toLowerCase(), r.id); };
    loadSites();
    const listCache = new Map(); // list -> Map(lowercase value -> value)
    const listVals = (list) => {
      if (!listCache.has(list)) listCache.set(list, new Map(db.prepare('SELECT value FROM lists WHERE list = ?').all(list).map(r => [r.value.toLowerCase(), r.value])));
      return listCache.get(list);
    };

    const errors = [];
    const known = db.prepare('SELECT id FROM employees WHERE staff_id = ? AND deleted_at IS NULL');
    const before = new Set(db.prepare('SELECT staff_id FROM employees WHERE deleted_at IS NULL').all().map(r => r.staff_id)); // in Rostr before this file
    const seen = new Set(); // Staff IDs of earlier rows in this file
    const ROW_FAILED = {}; // thrown to roll back one bad row (sites or list values it added)
    for (const { n, values } of rows) {
      const ns = out.new_sites.length, nl = out.new_list_values.length;
      try { tx(db, () => {
      const body = { custom: {} };
      let failed = false;
      const fail = (field, message) => {
        const m = maps.find(x => (x.label ?? x.header) === field || x.header === field);
        const v = m ? values.get(m.header) : null;
        errors.push({ row: n, field, message, value: v === null || v === undefined ? null : String(display(v)) }); failed = true;
      };
      const sidCell = values.get(staff);
      const sidText = sidCell === null ? null : asText(sidCell);
      if (sidText !== null && seen.has(sidText)) { fail(staff, `${sidText} is used twice in the file`); throw ROW_FAILED; }
      if (sidText !== null) seen.add(sidText);
      const existing = sidText !== null && before.has(sidText);
      if (existing) {
        out.existing++;
        if (b.mode === 'add_only') { out.kept++; return; }
      }
      for (const m of maps) {
        const v = values.get(m.header);
        if (v === null) continue; // a blank cell leaves the value alone
        try {
          if (m.action === 'custom') body.custom[m.key] = convert(typeOf.get(m.key), v);
          else if (m.key === 'site_id') {
            const name = asText(v);
            if (!sites.has(name.toLowerCase())) {
              sites.set(name.toLowerCase(), records.create(db, 'site', { name }).id);
              out.new_sites.push(name);
            }
            body.site_id = sites.get(name.toLowerCase());
          } else if (m.key === 'status') {
            const s = statuses.find(x => x.value.toLowerCase() === asText(v).toLowerCase() || x.label.toLowerCase() === asText(v).toLowerCase());
            if (!s) throw new Error('unknown status');
            body.status = s.value;
          } else if (LIST_OF[m.key]) {
            const list = LIST_OF[m.key], vals = listVals(list), text = asText(v);
            if (!vals.has(text.toLowerCase())) {
              lists.addValue(db, list, { value: text });
              vals.set(text.toLowerCase(), text);
              out.new_list_values.push({ list, value: text });
            }
            body[m.key] = vals.get(text.toLowerCase());
          } else body[m.key] = convert(typeOf.get(m.key), v);
        } catch (e) { fail(m.label ?? m.header, e.message); }
      }
      if (!failed) {
        const sid = body.staff_id;
        const inRostr = existing && b.mode === 'upsert' && known.get(sid);
        try {
          if (inRostr) { records.update(db, 'employee', inRostr.id, body); out.updated++; } else { records.create(db, 'employee', body); out.created++; }
        } catch (e) {
          if (!e.status) throw e;
          if (e.code === 'duplicate') fail(staff, `${sid} is already in Rostr`);
          else fail(maps.find(m => e.message.startsWith(m.label ?? m.header))?.header ?? null, e.message);
        }
      }
      if (failed) throw ROW_FAILED;
      }); } catch (e) {
        if (e !== ROW_FAILED) throw e;
        // the row's own sites and list values were rolled back: forget them too
        out.skipped++; out.new_sites.length = ns; out.new_list_values.length = nl; loadSites(); listCache.clear();
      }
    }
    // created/updated count only the rows that went in; a failed row was rolled back on its own
    if (errors.length && !skipBad && !dry) throw httpError(400, 'import_errors', `${errors.length} problems in the file; nothing was imported`, { errors });
    out.errors = errors;
    if (!canCreate && (out.new_fields.length || out.new_sites.length || out.new_list_values.length)) {
      const { created, updated, ...needs } = out; // a supervisor may not add fields, sites or list values: a manager adds them first
      throw httpError(400, 'needs_manager', 'A manager must add these fields, sites and list values first; nothing was imported', { needs });
    }
    if (dry) { DRY.out = out; throw DRY; }
    return out;
  }); } catch (e) { if (e === DRY) return { ...DRY.out, dry_run: true }; throw e; }
}

module.exports = { preview, commit };
