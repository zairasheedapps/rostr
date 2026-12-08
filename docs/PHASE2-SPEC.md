# Rostr phase 2 spec: manpower core (backend)

Phase 2 builds on phase 1 (`PHASE1-SPEC.md`) and keeps all of its rules: the standard library only, every SQL value
bound, keys whitelisted, the Host/Origin guard, and node:test.

There is still no UI and no auth. Every date is a local calendar date in `YYYY-MM-DD`.

**One source for "today":** a `today()` helper in `server/dates.js` builds the PC's local `YYYY-MM-DD`. Never use
`toISOString().slice(0,10)`: that gives the UTC date. Tests override "today" with env `ROSTR_TODAY`. Every default
date and every future-date check uses `today()`. Kept simple so the rules work for any company.

The phase is built in two runs:
- **2a:** sections 1 to 7
- **2b:** section 8 (Excel), which is the one place a dependency is allowed

## Design choices, and why

- **Leave is stored once.** It is kept as leave records with a date range. Older tools keep leave in two places (employee
  status and day entries) and needed backfill jobs to keep them in step. In Rostr there is no leave status: an employee
  is "on leave on D" only when an approved leave record covers D.
  - The `leave` status group is removed from `GROUPS`. The allowed groups are `working`, `inactive` and
    `offboarded`.
  - The seeded `on_leave` status is removed from the phase 1 seed (no installs exist yet).
  - Update phase 1 tests 12 and 14 to match.
- **Attendance is the daily log only.** No kiosk, so there is no check-in or check-out, no Late/Early, no OT and no
  hour bank. A day is `present` or `absent`, set by a manager. There is also no pending or approval
  step for leave: a manager enters it already approved.
- **Manpower gaps:** keep required, active, on leave, vacant (to be filled), to be added, excess and gap. Drop the
  buffer pool, WCC, low-performance exclusion and offsets: they were one contract's rules. They can come back later as
  a plugin.
- **History is one events table.** It replaces `remarks`, `shiftHistory` and the status pills' guesswork.
- **Replacement is one link.** The new employee stores `replaces_id`. "Replaced by" is computed and never stored, so
  the two can't drift apart.

## 1. Schema changes (migration 2)

- **`lists` gets `meta TEXT NOT NULL DEFAULT '{}'`.**
  - For shifts, `meta` is `{ start: 'HH:MM', end: 'HH:MM' }`, both optional. An overnight shift has end < start.
  - Validate the times on add and update of a shift.
  - The API accepts `meta` on POST and PATCH for the `shifts` list only.
- **`lists` allows `list = 'leave_types'`.** Seed: Annual, Sick, Emergency, Unpaid, Other.
- **New employee core fields:**
  - `replaces_id`: a reference to an employee, nullable, not itself, and must exist (it may be deleted or offboarded).
  - `replacement_type`: `permanent` or `temporary`, required when `replaces_id` is set, otherwise null.
  - `no_replacement_needed`: yes/no, default false.
- **`settings` seeds:**
  - `weekly_off_days = []`, a list of numbers from 0 (Sunday) to 6 (Saturday). The setup wizard asks later.
  - `GET/PUT /api/settings/calendar` reads and writes `{ weekly_off_days }`.
- **Table `holidays`:** `id`, `date` (unique), `name`. Routes: `GET /api/holidays?year=`, `POST`, `DELETE /:id` (a
  hard delete is fine for this table).
- **Table `leaves`:**
  - Columns: `id`, `employee_id` (FK), `type` (`leave_types` value), `from_date`, `to_date` (>= from), `reason` (max
    500), `status` (`approved` or `cancelled`), `created_at`, `updated_at`.
  - Index on `(employee_id, from_date, to_date)`.
- **Table `attendance`:**
  - Columns: `id`, `employee_id` (FK), `date`, `status` (`present` or `absent`), `remark` (max 500, nullable),
    `source` (`daily_log` or `manual`), `created_at`, `updated_at`.
  - `UNIQUE(employee_id, date)`.
- **Table `requirements`:** `id`, `site_id` (FK), `position` (`positions` value), `required` (an integer >= 0),
  `notes`, `UNIQUE(site_id, position)`.
- **Table `events`:**
  - Columns: `id`, `employee_id`, `type`, `from_value`, `to_value`, `effective_date`, `note`, `created_at`.
  - Event types: `created`, `status`, `site`, `position`, `shift`, `deleted`, `restored`, `leave_added`,
    `leave_cancelled`.

## 2. Employee lifecycle

- **Change events.** On employee create and update, write one event for each change to `status`, `site_id`, `position`
  or `shift`, plus `created`, `deleted` and `restored`. Write them in the same transaction as the change.
  - The update body may carry `effective_date` (default today, never in the future) and `note`. Both go on the
    events written by that update.
- **Days in status:** `GET /api/employees/:id` adds `status_since`, which is the `effective_date` of the latest status
  event, else `joining_date`, else `created_at`'s date.
- **History:** `GET /api/employees/:id/events` returns the events, newest first.
- **Replacement:**
  - `GET /api/employees/:id` adds `replaced_by: [{id, name, replacement_type}]`, computed from `replaces_id`.
  - `GET /api/employees/open-slots` lists every employee in a status of group `offboarded` with no live employee pointing at
    them through `replaces_id`, and `no_replacement_needed = false`. Each slot gives `{ employee, site_id, position,
    last_working_date, days_vacant }`. `days_vacant` counts from `last_working_date`, else the latest status event, and is
    never below 0.
- **Working on D:** an employee is working on D when all of these hold:
  - their status group is `working`
  - `joining_date` is null or <= D
  - `last_working_date` is null or >= D
  - they are not deleted

  An employee in a status of group `offboarded` still counts as working up to and including their
  `last_working_date`, if it is set and >= D. This is the "resigned until last working day" rule.
- **Trainees:** there is no separate training group. A company that wants a "Training" status adds it in group
  `working`, so trainees are expected and marked in the daily log, like everyone else.

## 3. Calendar

- **`isOffDay(D)`:** D's weekday is in `weekly_off_days`, or D is a holiday.
- **`GET /api/calendar?from=&to=`:** returns each date with `{ date, off, holiday_name? }`. The range is at most 366
  days.

## 4. Leave

- **Create:** `POST /api/leaves {employee_id, type, from_date, to_date, reason?}`.
  - Refuse with 409 `leave_overlap` (giving the overlapping leave) if it overlaps an approved leave of the same employee.
  - Creating writes a `leave_added` event.
- **Cancel:** `POST /api/leaves/:id/cancel` sets `status = 'cancelled'` and writes an event.
  `POST /api/leaves/:id/restore` sets it back to approved, re-checking overlap. These two are the undo.
- **Edit:** `PATCH /api/leaves/:id` takes `type`, dates and `reason`, re-checking overlap.
- **List:** `GET /api/leaves?employee_id=&from=&to=&status=`. It returns leaves overlapping the range, with
  `days` = the calendar days in the range and `working_days` = those days that are not off days.
- **On leave:** `onLeave(db, employeeId, D)` is true when an approved leave covers D. It ignores off days: a leave over a
  holiday still covers it.
- **Returning soon:** `GET /api/leaves/returning?days=7` lists approved leaves whose `to_date` is from today to today +
  N, so `to_date + 1` is the return day.

## 5. Daily log (attendance)

- **`GET /api/daily-log?date=D`.** D must be <= today, otherwise 400 `future_date`. Response:
  `{ date, off: bool, holiday_name?, rows: [...] }`.
  - The rows include every employee working on D (section 2) and every employee with an attendance record on D. They are
    sorted by site name, then position, then name.
  - Each row is `{ employee: {id, staff_id, name, site_id, position, shift}, state, remark }`. `state` is one of
    `present`, `absent`, `leave` (an approved leave covers D) or `unmarked`.
  - A `leave` row with an existing attendance record also returns that record's status.
- **`POST /api/daily-log { date, absent: [{employee_id, remark?}], present_rest: true }`.** One transaction:
  - Each listed employee gets an absent record, created or updated.
  - With `present_rest`, every other working, non-leave employee without a record gets `present` with source
    `daily_log`. An employee listed earlier and now not listed flips from absent to present.
  - Employees on leave are never written to.
  - **Manual records:** `present_rest` changes only records whose source is `daily_log`. A record with source
    `manual` is left as it is and counted as `unchanged`.
  - **Off days:** if D is an off day, `present_rest` is ignored unless the body has `include_off_day: true`.
    Listed absents are still written.
  - The response gives the counts `{ present, absent, leave, unchanged }`.
- **Single edits:** `PATCH /api/attendance/:employee_id/:date {status, remark}` with source `manual`. It refuses a
  future date, a date before `joining_date`, a date after `last_working_date`, and a day on approved leave (400 with
  the reason). Also
  `DELETE /api/attendance/:employee_id/:date`, which is a hard delete because the record can be recreated.
- **`POST /api/daily-log/match { date, text }`.** Matches a pasted list of names or badges.
  - Take one line per name or ID. Strip numbering like `1.` or `2)`.
  - The note is the text after the first `-`, `–` or `:`. Ignore a line that is under 3 characters once cleaned.
  - Match against the rows for that date, case-insensitively, in this order:
    1. an exact `staff_id` token of 3 or more characters
    2. the name contains the whole line
    3. every word of 3 or more characters appears in the name
  - Output: `{ matched: [{line, employee_id, note}], ambiguous: [{line, candidates:[ids]}], not_found: [line] }`.
  - It never writes anything.

## 6. Manpower (requirements and gaps)

- **CRUD:** `GET/POST /api/requirements`, `PATCH/DELETE /api/requirements/:id`. Delete is a hard delete; the
  response returns the row for undo. The upsert key is `(site_id, position)`.
- **`GET /api/manpower?date=D`** (D defaults to today). For each site × position that has a requirement or any
  employee:
  - `required`
  - `active`: working on D (section 2)
  - `on_leave`: of the active employees, those on leave on D
  - `roster` = `active`. Employees on leave still hold their seat.
  - `vacant` = open slots (section 2) for this site and position
  - `shortage` = `max(0, required - roster)`
  - `to_be_filled` = `min(vacant, shortage)`
  - `to_be_added` = `shortage - to_be_filled`
  - `excess` = `max(0, roster - required)`
  - `gap` = `roster - required`

  The response adds per-site totals and a grand total, and is sorted by site name then position sort.
- **Capacity check:** `GET /api/manpower/check?site_id=&position=` returns `{ required, roster, full: roster >= required }`.
  The UI uses it to warn when adding an employee to a full position.

## 7. Dashboard

`GET /api/dashboard?date=D` (D defaults to today, never in the future):

- `total`: live employees whose status group isn't `offboarded`, plus those still working on D.
- `expected`: working on D, not on leave on D. If D is an off day, it is 0.
- `present` and `absent`: attendance records on D among the expected employees.
- `unmarked` = `expected - present - absent`.
- `on_leave`: live employees on leave on D.
- `by_status`: a count per status value, excluding group `offboarded` except those still within their LWD.
- `by_site`, `by_position`, `by_vendor`, `by_shift`: counts of `total` employees.
- `manpower`: the grand total from section 6, `{ required, roster, shortage, to_be_filled, to_be_added, excess }`.
- `open_slots`: count, plus count older than 30 days.
- `returning_soon`: count from section 4 for 7 days.
- `attendance_rate_30d`: present / (present + absent) over the last 30 days before D. Null if there are no records.
- `new_hires_30d`: live employees with a `joining_date` in the 30 days up to D.
- `left_30d`: employees whose `last_working_date` falls in the 30 days up to D, or who have a `status` event into group
  `offboarded` in that range.

## 8. Excel (phase 2b; separate run after 2a passes)

- **Dependency:** `exceljs`, pinned to an exact version. It is the only runtime dependency, and esbuild bundles it
  into the exe later.
- **Exports** (`GET`, returning an `.xlsx` with a safe ASCII filename and the right content type). Every column title
  comes from the field labels.
  1. `/api/export/employees?<same filters as list>`: core columns, then custom fields with `show_export`, in sort order.
     Dates are real dates. Dropdowns stay as text.
  2. `/api/export/daily?date=D`: the daily log rows, plus a summary per site (total, present, absent, leave).
  3. `/api/export/month?month=YYYY-MM`: one row per employee who was working on any day of the month. Columns: ID, Name,
     Site, Position, then one column per day with a code (`P` present, `A` absent, `L` leave, `O` off day, blank for
     unmarked), then totals for P, A and L.
  4. `/api/export/manpower?date=D`: the section 6 table, plus an open-slots sheet.
  5. `/api/export/leaves?from=&to=`: one row per leave.
- **Formula injection:** imported data could be hostile. Write every text value as a string-typed cell, never as a
  formula. Excel doesn't evaluate string cells, so no `'` prefix is needed and a round-trip keeps the value exact. A
  test checks that a value starting with `=` is stored as a string cell, not a formula.
- **Import of employees, in two steps.**
  - **`POST /api/import/employees/preview`** with body `{ file: base64 xlsx, sheet? }`. The file may be up to 10 MB,
    which is about 13.4 MB of JSON, so the import routes alone have a 14 MB body limit.
    - Read the first sheet (or `sheet`). Row 1 is the headers.
    - Suggest a column mapping. Match a header to a core field label or key, then to a custom field label,
      case-insensitively and ignoring spaces and punctuation. An unmatched header becomes
      `{ action: 'new_field', suggested_type }`, where the type is guessed from the values: all dates, all numbers,
      at most 15 distinct values (`select`), otherwise `text`.
    - Return `{ headers, mapping, sample: first 5 rows, row_count }`. Store nothing.
  - **`POST /api/import/employees/commit`** with body `{ file, sheet?, mapping, mode: 'create' | 'upsert' }`. `upsert`
    matches on `staff_id`.
    - In one transaction: create any requested new fields, map unknown list values (position, shift, vendor) by adding
      them to their lists, and map a site name to a site, creating it if missing.
    - Validate every row and collect the errors: `[{ row, field, message }]`.
    - If any row fails, roll back and return 400 with all the errors. Otherwise return
      `{ created, updated, new_fields, new_list_values, new_sites }`.
    - Text in any script passes through unchanged. Test this with Cyrillic, Devanagari or CJK text only. Never write
      Arabic or Urdu characters in code, tests or data: the owner's rule forbids creating them.

## Tests

**2a:**
- **Migration:** migration 2 on a phase 1 database keeps the data, and the `on_leave` seed is absent from new
  databases.
- **Events:** each tracked change writes one event, in the same transaction; a failed update writes none.
  `effective_date` in the future is refused. `status_since` is correct.
- **Replacement:**
  - `replaces_id` set to itself is refused, and `replacement_type` is required with it
  - `replaced_by` is computed
  - open slots follow the rules, including `no_replacement_needed`
- **Working on D:** the edges for `joining_date` and `last_working_date`, and offboarded until the LWD.
- **Calendar:** off days come from weekly days and holidays.
- **Leave:**
  - an overlap gives 409, and cancel then restore re-checks overlap
  - `working_days` skips off days
  - `onLeave` checks the edges
  - returning soon is correct
- **Daily log:**
  - a future date gives 400
  - a `manual` record is never flipped by `present_rest`
  - on an off day, `present_rest` is ignored without `include_off_day`
  - the row states are right
  - posting absents marks the rest present, never writes leave employees, and is idempotent when posted twice
  - re-posting with a different absent list flips states correctly
- **Matcher:** an ID match, the name-contains case, the all-words case, ambiguous, not found, numbering stripped, a
  note extracted, and a short line ignored.
- **Manpower:** a fixed scenario with hand-computed expected numbers for every column, including vacant capped by
  shortage, excess and on leave.
- **Dashboard:** a fixed scenario with hand-computed numbers. An off day gives `expected` 0.
- **API smoke:** every new route.

**2b:**
- **Export round-trip:** export employees, then import the file back in upsert mode, and nothing changes.
- **Month grid:** the codes are correct for a seeded month.
- **Formula injection:** a value starting with `=` is stored as a string cell, not a formula.
- **Import:**
  - the preview suggests mappings and new field types
  - a commit with one bad row rolls everything back and reports it
  - new fields, list values and sites are created
- **Size:** an import over 10 MB is refused.
