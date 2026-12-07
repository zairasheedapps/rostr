'use strict';
const { httpError, isDate } = require('./validate');

const DAY = 864e5;
const ms = (d) => Date.parse(d + 'T00:00:00Z');
const pad = (n) => String(n).padStart(2, '0');

// The only source of "today": the PC's local calendar date. toISOString() would give the UTC date.
function today() {
  const e = process.env.ROSTR_TODAY;
  if (e) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(e)) throw new Error('ROSTR_TODAY must be YYYY-MM-DD');
    return e;
  }
  const d = new Date();
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

// Pure calendar arithmetic on YYYY-MM-DD text (UTC is only a calculator here, never "now").
const addDays = (d, n) => new Date(ms(d) + n * DAY).toISOString().slice(0, 10);
const diffDays = (a, b) => Math.round((ms(b) - ms(a)) / DAY);
const weekday = (d) => new Date(ms(d)).getUTCDay();

// A date from a request: empty means today; future dates are refused unless allowed.
function day(v, name = 'date', { allowFuture = false } = {}) {
  if (v === undefined || v === null || v === '') return today();
  if (!isDate(v)) throw httpError(400, 'invalid_value', `${name}: a date as YYYY-MM-DD is needed`);
  if (!allowFuture && v > today()) throw httpError(400, 'future_date', `${name} cannot be in the future`);
  return v;
}

module.exports = { today, addDays, diffDays, weekday, day };
