'use strict';
// Core fields are table columns (key = column name). Adding an entity (e.g. vendor) = one more entry here plus its table.
const ENTITIES = {
  employee: {
    table: 'employees',
    core: [
      { key: 'staff_id', label: 'Staff ID', type: 'text', required: true },
      { key: 'name', label: 'Name', type: 'text', required: true },
      { key: 'status', label: 'Status', type: 'list', list: 'statuses', required: true, default: 'active' },
      { key: 'site_id', label: 'Site', type: 'ref', ref: 'site' },
      { key: 'position', label: 'Position', type: 'list', list: 'positions' },
      { key: 'shift', label: 'Shift', type: 'list', list: 'shifts' },
      { key: 'vendor', label: 'Vendor', type: 'list', list: 'vendors' },
      { key: 'joining_date', label: 'Joining date', type: 'date' },
      { key: 'last_working_date', label: 'Last working date', type: 'date' },
      { key: 'replaces_id', label: 'Replaces', type: 'ref', ref: 'employee' },
      { key: 'replacement_type', label: 'Replacement type', type: 'select', options: ['permanent', 'temporary'] },
      { key: 'no_replacement_needed', label: 'No replacement needed', type: 'yesno', required: true, default: false },
    ],
  },
  site: {
    table: 'sites',
    core: [
      { key: 'name', label: 'Name', type: 'text', required: true },
      { key: 'active', label: 'Active', type: 'yesno', required: true, default: true },
    ],
  },
};

// Pick list name -> the table column that stores its values (a rename rewrites it). Fixed names: safe in SQL text.
const LISTS = {
  positions: { table: 'employees', col: 'position' },
  shifts: { table: 'employees', col: 'shift' },
  vendors: { table: 'employees', col: 'vendor' },
  leave_types: { table: 'leaves', col: 'type' },
};

// Leave is a record with dates, not a status, so there is no 'leave' group.
const GROUPS = ['working', 'inactive', 'offboarded'];

const SEED_STATUSES = [
  ['active', 'Active', 'working'],
  ['inactive', 'Inactive', 'inactive'],
  ['resigned', 'Resigned', 'offboarded'],
  ['offboarded', 'Offboarded', 'offboarded'],
];

// [key, label, type, show_filter, options]
const SEED_FIELDS = [
  ['nationality', 'Nationality', 'text', 0],
  ['id_number', 'ID number', 'text', 1],
  ['sponsor', 'Sponsor / employer', 'text', 0],
  ['mobile', 'Mobile', 'phone', 1],
  ['email', 'Email', 'email', 1],
  ['education', 'Education', 'select', 0, ['None', 'School', 'Diploma', 'Bachelor', 'Master', 'Other']],
];

// Keys a custom field may never take: core columns and bookkeeping columns.
const reserved = (entity) => new Set([...ENTITIES[entity].core.map(d => d.key), 'id', 'custom', 'created_at', 'updated_at', 'deleted_at']);

module.exports = { ENTITIES, LISTS, GROUPS, SEED_STATUSES, SEED_FIELDS, reserved };
