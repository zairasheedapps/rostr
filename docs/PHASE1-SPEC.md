# Rostr phase 1 spec: fields engine and storage

Backend only. No UI in this phase: screens come after the PNG design step (phase 4). Phase 1 delivers the data
layer and a JSON API that a later UI renders from.

## Rules

- **Runtime:** Node 24 and its standard library only. No npm runtime dependencies. Dev tools such as esbuild come
  later with the build.
- **Code layout:** CommonJS, `'use strict'`, small files.
- **Storage:** `node:sqlite` (`DatabaseSync`). Turn on WAL and set `busy_timeout = 5000` and `foreign_keys = ON`.
- **Data folder:** `process.env.ROSTR_DATA` if set, otherwise `%LOCALAPPDATA%\Rostr`. The database file is
  `rostr.db`.
- **Warnings:** at startup, drop Node's default warning listener and re-print every warning except the SQLite
  experimental one.
- **SQL safety:** every SQL value is a bound parameter. A custom-field key is used in SQL only after it has been
  looked up in the `fields` table and matched `^[a-z][a-z0-9_]{0,39}$`.
- **Server:** listens on `127.0.0.1` only. The port comes from `PORT`, default `8765`. No login in phase 1: the app
  is local and single-user. Auth is phase 3.
- **Request guard (against DNS rebinding and other sites):**
  - Reject with 403 any request whose `Host` is not `127.0.0.1:<port>` or `localhost:<port>`.
  - For writes (POST, PATCH, DELETE), `Origin` must be absent or equal `http://127.0.0.1:<port>` or
    `http://localhost:<port>`.

## Files

```
app/
  server/
    main.js      start: open db, migrate, seed, http server
    db.js        open, pragmas, migrations (schema_version table)
    entities.js  core field definitions per entity (code, fixed)
    fields.js    custom field definitions: list, create, update, archive, restore, reorder
    validate.js  value checks per type
    records.js   generic CRUD, search and filter for employees and sites
    lists.js     pick lists: positions, shifts, vendors
    api.js       http routes and JSON in/out
  tests/         node:test files (run: node --test tests/)
  package.json   "test": "node --test tests/"
```

## Entities (v1)

- **employee**
- **site**

The code has an entity map, so adding `vendor` later is one entry.

### Core fields

Core fields are columns in the table. The app logic depends on them, so they can't be removed. They can be
relabelled through `labels` overrides in `settings`.

| entity | key | type | required | notes |
|---|---|---|---|---|
| employee | `staff_id` | text | yes | unique |
| employee | `name` | text | yes | |
| employee | `status` | list:statuses | yes | default `active`; see Statuses |
| employee | `site_id` | reference to site | no | `ON DELETE RESTRICT`: deleting a site that still has employees answers 409 with the count |
| employee | `position` | list:positions | no | |
| employee | `shift` | list:shifts | no | |
| employee | `vendor` | list:vendors | no | |
| employee | `joining_date` | date | no | |
| employee | `last_working_date` | date | no | |
| site | `name` | text | yes | unique |
| site | `active` | yesno | yes | default true |

Both tables also have `id INTEGER PRIMARY KEY`, `custom TEXT NOT NULL DEFAULT '{}'`, `created_at`, `updated_at`
(ISO UTC) and `deleted_at` (NULL while live).

Table `settings`: `key TEXT PRIMARY KEY, value TEXT` (JSON). Core label overrides are stored as
`labels.<entity>` = `{ key: label }`.

## Statuses

Statuses are a list, not fixed values, because in real use they keep growing.

- Table `statuses`: `id`, `value` (unique, key-like), `label`, `group`, `color`, `sort`, `archived_at`.
- `group` is one of: `working`, `leave`, `inactive`, `offboarded`. App logic reads only `group`, never a status
  value.
- Seed:

| value | label | group |
|---|---|---|
| `active` | Active | working |
| `on_leave` | On leave | leave |
| `inactive` | Inactive | inactive |
| `resigned` | Resigned | offboarded |
| `offboarded` | Offboarded | offboarded |

- The `value` never changes once created. Label, group, color and sort can change.
- Archive hides a status from pickers and keeps it on records.

## Custom fields

Table `fields`:

- `id`
- `entity`
- `key`, unique per entity and never changes
- `label`
- `type`
- `options`, a JSON array, for select only
- `required` (0 or 1)
- `section`, text, default `'Details'`
- `sort`, an integer
- `show_list`, `show_filter`, `show_export` (0 or 1)
- `builtin` (0 or 1)
- `archived_at`, NULL while active
- `created_at`, `updated_at`

**Types:**
- `text`: max 500
- `longtext`: max 5000
- `number`: finite
- `date`: `YYYY-MM-DD` and a real date
- `select`: the value is one of the options
- `yesno`: boolean
- `phone`: digits, spaces and `+-()`, at least 5 digits
- `email`: a simple `x@y.z` check
- `file`: a string path. Upload comes in phase 2.

The empty value is `null`. A required field rejects `null`.

**Key:** made from the label on create. Lowercase it, change non-alphanumerics to `_`, trim, max 40 characters,
and make it start with a letter. If the key is already used for this entity, add `_2`, `_3` and so on. Core field
keys are reserved.

**Rename:** changes the label only. The key stays the same.

**Type change:** allowed only if every existing non-null value passes the new type. Otherwise answer 409 with the
number of records that fail.

**Select options:** may be added or renamed.
- A rename rewrites the stored values in one transaction.
- Removing an option that records still use answers 409 with the count, unless the request includes
  `{ replaceWith: <option or null> }`.

**Archive:** sets `archived_at`. The values stay in the records. Restore clears `archived_at`.
- Archived fields drop out of the schema, list, filter and export.
- Their values are kept and are returned only with `?includeArchived=1`.

**Reorder:** takes an array of field ids and sets `sort`.

**Built-in optional fields,** seeded once for employee, with `builtin = 1`. They can be renamed, edited and archived
like any other field.

| key | label | type |
|---|---|---|
| `nationality` | Nationality | text |
| `id_number` | ID number | text |
| `sponsor` | Sponsor / employer | text |
| `mobile` | Mobile | phone |
| `email` | Email | email |
| `education` | Education | select |

The `education` options are: None, School, Diploma, Bachelor, Master, Other.

## Records

- **Create and update:**
  - The body holds core fields and `custom: { key: value }`.
  - Unknown custom keys answer 400.
  - **Required fields:** enforced on create for every required field. On update, only for keys that are sent, so
    adding a new required field never blocks edits to older records.
  - Writing a value to an archived key answers 400.
  - Update is a partial merge of `custom`. Keys that aren't sent stay unchanged.
- **Delete:** a soft delete. It sets `deleted_at`, and `POST /api/:entity/:id/restore` undoes it. The id stays
  stable for later leave and attendance rows. Deleted records drop out of the list, search and uniqueness checks
  unless `?includeDeleted=1` is sent. `staff_id` and site `name` are unique among live records only, enforced with
  a partial unique index `WHERE deleted_at IS NULL`.
- **List:** `GET /api/:entity?q=&page=&size=&sort=&dir=&f.<key>=<value>`.
  - `q` searches the core text fields and the custom fields that have `show_filter = 1`.
  - `f.<key>` gives an exact match on core or custom fields. Custom fields use
    `json_extract(custom, '$.' || ?)`, with the key coming from the `fields` table.
  - `sort` must be a core column or an active custom key from `fields`. `dir` must be `asc` or `desc`. Anything
    else answers 400, because ORDER BY can't take a bound parameter.
  - Filter values are converted to the field's type before binding:
    - `number` becomes a number
    - `yesno` becomes 1 or 0 (`json_extract` returns 1 or 0 for JSON booleans)
    - everything else stays as text
    - a value that won't convert answers 400
  - `size` is at most 500.
  - The response is `{ items, total }`.
- **Search:** `q` uses `LIKE` with `%`, `_` and `\` escaped.

## Lists

Table `lists`: `id`, `list` (positions | shifts | vendors), `value`, `sort`, `archived_at`.

- Uniqueness is on `(list, value)`.
- **Rename** rewrites the employee column in the same transaction.
- **Archive** hides the value from pickers but keeps it on records.

## Schema endpoint

`GET /api/schema/:entity` returns everything a UI needs to render forms, tables, filters and exports from data
alone:

```
{ entity, core: [ {key,label,type,required,options|list|ref} ],
  custom: [ {id,key,label,type,options,required,section,sort,show_list,show_filter,show_export,builtin} ],
  sections: [ ...in order ] }
```

## API summary

```
GET    /api/schema/:entity
GET    /api/fields/:entity?includeArchived=1
POST   /api/fields/:entity                 {label,type,options?,required?,section?,show_*?}
PATCH  /api/fields/:entity/:id             {label?,type?,options?,optionRenames?:{old:new},replaceWith?,required?,section?,show_*?}
POST   /api/fields/:entity/:id/archive
POST   /api/fields/:entity/:id/restore
POST   /api/fields/:entity/reorder          {ids:[...]}
GET    /api/:entity                        list, search, filter
POST   /api/:entity
POST   /api/:entity/:id/restore
GET    /api/:entity/:id
PATCH  /api/:entity/:id
DELETE /api/:entity/:id
GET    /api/statuses | POST /api/statuses | PATCH /api/statuses/:id | POST /api/statuses/:id/archive | /restore
GET    /api/lists/:list
POST   /api/lists/:list                    {value}
PATCH  /api/lists/:list/:id                {value?}   (a rename cascades to employees)
POST   /api/lists/:list/:id/archive | /restore
```

- **Errors:** JSON `{ error, code }` with status 400, 404 or 409.
- **Body limit:** 1 MB.
- **Content type:** only `application/json` is accepted for writes.

## Tests (node:test, each run uses a temp `ROSTR_DATA`)

1. Migrations run twice without error. The data persists after reopening.
2. Field create: the key is made from the label, duplicates get `_2`, and a reserved key is refused.
3. Every type: a valid value passes and a bad value is refused. A required field refuses `null`.
4. Rename keeps the key and existing values.
5. Type-change guard: 409 with the failing count, and success after the values are fixed.
6. Select:
   - an option rename rewrites the records
   - removing an option that is in use answers 409
   - `replaceWith` works
7. Archive hides the field from the schema and list but keeps the values. Restore brings them back.
8. Records:
   - an unknown or archived custom key is refused
   - a partial update keeps the other keys
   - a new required field doesn't block updating an old record
   - delete hides the record and restore brings it back with the same id
   - a deleted employee's `staff_id` can be reused
   - deleting a site that has employees answers 409
9. Filters:
   - core and custom exact matches
   - `q` across custom fields with `show_filter`
   - an injection attempt on the `f.` key (`f.x') OR 1=1--`) answers 400 and returns nothing
   - `LIKE` wildcards are escaped
   - number and yes/no filters match (`f.age=5`, `f.has_licence=true`)
   - a bad `sort` or `dir` answers 400
10. A list rename cascades to employees. An archived list value stays on its records.
11. API smoke test: start the server on a random port, run one request per route, check the status codes.
12. Seed: the built-in fields and statuses exist once after two starts.
13. Request guard:
    - a wrong `Host` answers 403
    - a write with a foreign `Origin` answers 403
    - a write with no `Origin` works
14. Statuses: the status group drives the logic. A new status in group `leave` is counted as leave by a helper
    `statusGroup(value)`.
