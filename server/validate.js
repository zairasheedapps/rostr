'use strict';
const TYPES = ['text', 'longtext', 'number', 'date', 'select', 'yesno', 'phone', 'email', 'file'];
const KEY_RE = /^[a-z][a-z0-9_]{0,39}$/;

const LIMITS = { employees: 5000, fields: 100, sites: 500, list_values: 500 };

function httpError(status, code, message, extra) {
  return Object.assign(new Error(message), { status, code, extra });
}
const bad = (msg) => httpError(400, 'invalid_value', msg);

function isDate(s) {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(s + 'T00:00:00Z');
  return !isNaN(d) && d.toISOString().slice(0, 10) === s;
}

// def = { label, type, options?, required? }. Returns the value to store (empty string becomes null) or throws 400.
function checkValue(def, v) {
  if (v === '') v = null;
  if (v === null) {
    if (def.required) throw bad(`${def.label} is required`);
    return null;
  }
  const str = (max) => { if (typeof v !== 'string' || v.length > max) throw bad(`${def.label}: text up to ${max} characters`); };
  switch (def.type) {
    case 'text': case 'file': str(500); break;
    case 'longtext': str(5000); break;
    case 'number': if (typeof v !== 'number' || !Number.isFinite(v)) throw bad(`${def.label}: a number is needed`); break;
    case 'date': if (!isDate(v)) throw bad(`${def.label}: a date as YYYY-MM-DD is needed`); break;
    case 'select': if (!(def.options || []).includes(v)) throw bad(`${def.label}: not one of the options`); break;
    case 'yesno': if (typeof v !== 'boolean') throw bad(`${def.label}: true or false is needed`); break;
    case 'phone':
      if (typeof v !== 'string' || !/^[0-9 +\-()]+$/.test(v) || v.replace(/\D/g, '').length < 5) throw bad(`${def.label}: not a phone number`);
      break;
    case 'email': if (typeof v !== 'string' || v.length > 254 || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v)) throw bad(`${def.label}: not an email`); break;
    default: throw bad(`unknown type ${def.type}`);
  }
  return v;
}

// 409 limit_reached when the counting query (a COUNT(*) AS n) is already at the limit.
function checkLimit(db, what, sql, ...params) {
  if (db.prepare(sql).get(...params).n >= LIMITS[what]) {
    throw httpError(409, 'limit_reached', `Limit reached: at most ${LIMITS[what]} ${what.replace('_', ' ')}`, { limit: LIMITS[what] });
  }
}

// Label to key-like text: lowercase, non-alphanumerics to _, max 40, starts with a letter. Uniqueness is the caller's job.
function keyFromLabel(label) {
  let k = String(label).toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40).replace(/_+$/, '');
  if (!k) return 'field';
  if (!/^[a-z]/.test(k)) k = ('f_' + k).slice(0, 40);
  return k;
}

module.exports = { LIMITS, checkLimit, TYPES, KEY_RE, isDate, httpError, checkValue, keyFromLabel };
