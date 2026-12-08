# Rostr phase 3 spec: setup and security (backend)

This phase builds on phases 1 and 2 and keeps all their rules. Node's standard library only, except the `exceljs` already
added. Still no UI.

Rostr runs in two modes, chosen by env `ROSTR_MODE`:
- **`local`** (the default): the Windows exe. One database, on this PC only, at `127.0.0.1`.
- **`hosted`**: `rostr.zainrasheed.com`. Many workspaces, one database each, behind nginx with HTTPS.

The phase is built in two runs:
- **3a:** sections 1 to 7, which work in both modes
- **3b:** section 8, hosted workspaces

## 1. Setup wizard (first run)

- `GET /api/setup` returns `{ needs_setup: bool, mode }`. `needs_setup` is true until setup has been completed once.
- `POST /api/setup` is allowed only while `needs_setup` is true; after that it answers 409. The body:
  - `company_name`: text, 1 to 100 characters
  - `weekly_off_days`: array of numbers from 0 to 6
  - `admin`: `{ username, full_name, password }`
  - `lock`: bool, default true, `local` mode only. When false, nobody needs to log in on this PC; the admin account
    is still created so the lock can be turned on later. In `hosted` mode the lock is always on.
- Setup returns a **recovery code** once: 4 groups of 5 random characters (Crockford base32). Only its hash is stored.
  The code can reset the admin password if it is forgotten (section 3), and is then used up and replaced by a new one.
- Setup writes `company_name` and `lock` to `settings`, the off days to the calendar, the admin as a `manager`, and a
  `setup_done_at` timestamp. All in one transaction.
- Until setup is done, every `/api/*` route except `GET`/`POST /api/setup` answers 409 `setup_required`.

## 2. Users and roles

- Table `users`:
  - Columns: `id`, `username` (unique, case-insensitive, 3 to 40 of `[a-z0-9._-]`), `full_name`, `role`,
    `password_hash`, `active` (0/1), `created_at`, `updated_at`, `last_login_at`, `password_changed_at`.
  - `role` is one of `manager`, `supervisor` or `viewer`.
- **Password hashing:** `crypto.scrypt` with a random 16-byte salt, N=16384, r=8, p=1 and a 64-byte key. Stored as
  `scrypt$N$r$p$salt_b64$hash_b64`, and compared with `crypto.timingSafeEqual`.
- **Password rules:** 8 to 128 characters, not all the same character, and not equal to the username.
- **Roles:**

| Action | manager | supervisor | viewer |
|---|---|---|---|
| Read everything except users and backups | yes | yes | yes |
| Employees, leave, daily log, attendance: write | yes | yes | no |
| Import, exports | yes | yes | exports only |
| Fields, lists, statuses, sites, requirements, calendar, settings | yes | no | no |
| Users, backups, recovery code, workspace export/delete | yes | no | no |

  - The checks are made in one place: a role table on each route in `api.js`, not scattered through modules.
  - **The last active manager** can't be removed: deactivating them, demoting them or deleting them answers 409
    `last_manager`.
- **Routes:**
  - `GET /api/users`, `POST /api/users`
  - `PATCH /api/users/:id` with `full_name`, `role` or `active`
  - `POST /api/users/:id/password`. A manager sets anyone's password; a user changes their own and must give
    `current_password`.
  - Changing a password ends every other session of that user.
  - **Fresh checks:** on every request, the user's `role` and `active` are read from `users`, so a change takes effect
    at once. Deactivating a user also deletes their sessions.
  - **Supervisor imports:** a supervisor may import, but must not create manager-only things. Their import refuses
    `new_field` mappings, new sites and new list values with 400 `needs_manager`, listing what a manager must add
    first.

## 3. Sessions and login

- Table `sessions`: `id_hash` (sha256 of the token), `user_id`, `created_at`, `last_seen_at`, `expires_at`,
  `user_agent` (max 200 characters).
- `POST /api/login { username, password }`:
  - On success, create a 32-byte random token and set the cookie `rostr_session` to it: `HttpOnly`,
    `SameSite=Strict`, `Path=/`. `Secure` only in `hosted` mode. It lasts 30 days, sliding: `expires_at` moves when
    the session is used and the last move was more than a day ago.
  - It returns `{ user }`, without the hash.
  - Wrong username and wrong password give the same 401 `bad_login`, with the same timing: when the user doesn't
    exist, still run scrypt against a dummy hash.
- `POST /api/logout` deletes the session and clears the cookie.
- `GET /api/me` returns `{ user, company_name, mode, lock }`.
- **The lock:** when `lock` is on (always in `hosted` mode), every `/api/*` route needs a valid session, except setup,
  login, logout, `GET /api/me` and recovery. When `lock` is off (`local` mode only), requests act as the first active
  manager.
- `POST /api/recover { username, recovery_code, new_password }` resets a manager's password with the recovery code. It
  returns a new recovery code once, and the old one stops working. In `hosted` mode it is limited per workspace.
- **Rate limits** are kept in memory, keyed by IP plus username for login, and by IP for recover and setup:
  - 5 failures in 15 minutes lock that key for 15 minutes, answering 429 `too_many_attempts` with `retry_after`
    seconds.
  - A success clears the key's failures.
  - The counters reset through a module export only, never an HTTP route.
  - **Hosted mode also caps failures per IP:** 50 in 15 minutes. This stops one password being tried across many
    usernames.
- **Hashing is async:** use `crypto.scrypt`, never `scryptSync`, so a login doesn't block other requests.
- **Settings route:** `PUT /api/settings/lock { lock }` (manager only, `local` mode only). Turning the lock on needs the
  caller's current password in the body.

## 3b. Database holder

- The router gets the database through `getDb()`, the same way it gets `getPort`. It never captures a db handle at
  start.
- Restore, local delete and hosted workspaces swap or close databases at runtime, and requests must always use the
  current handle.

## 4. Request guard and headers

- The phase 1 Host/Origin guard stays for `local` mode. For `hosted`, see section 8.
- **On every response:**
  - `X-Content-Type-Options: nosniff`
  - `Referrer-Policy: no-referrer`
  - `X-Frame-Options: DENY`
  - `Cross-Origin-Opener-Policy: same-origin`
  - `Cache-Control: no-store` on `/api/*`
  - A CSP comes with the UI in phase 4.
- **Every write** needs `Content-Type: application/json` when it has a body. This is already true and blocks
  cross-site form posts.

## 5. Backups

- **Folder:** `<data>/backups/`. A backup file is named `rostr-YYYY-MM-DD_HHmmss.db` and made with
  `VACUUM INTO ?`, where the path is built by the server, never taken from the request.
- **When:**
  - **Automatic:** at start, and then every 24 hours while running, if the last backup is more than 20 hours old.
    Keep the newest 14 automatic backups.
  - **Manual:** `POST /api/backups` makes one now. Manual backups aren't counted in the 14, but are capped at 20.
  - If the target name already exists (two backups in the same second), add a suffix `-2`, `-3` and so on.
- **`GET /api/backups`** lists `{ name, size, created_at, kind }`.
- **`POST /api/backups/:name/restore`** (manager):
  - The name must match the file pattern exactly and exist in the folder. Never join a request path without that
    check.
  - First it backs up the current database as `pre-restore`.
  - It refuses with 409 a backup whose `schema_version` is newer than the app's.
  - Then, in order:
    1. Stop the backup timer.
    2. Close the database.
    3. Delete `rostr.db-wal` and `rostr.db-shm` if they exist, so the old WAL can't be replayed onto the restored
       file.
    4. Copy the backup over `rostr.db`.
    5. Reopen through the db holder and run the migrations.
    6. Restart the timer.
  - **Clean the restored data:**
    - Delete every session.
    - Re-insert the caller's session if that user exists in the restored data and is active. Otherwise the caller is
      logged out.
    - Rotate the recovery code and return the new one in the response, once.
  - The response says what was restored.
- **`GET /api/backups/:name/download`** downloads the file, after the same name check.

## 6. Limits

- **Records per workspace:** employees at most 5,000, custom fields per entity at most 100, sites at most 500, and list
  values at most 500 per list. Going over answers 409 `limit_reached` with the limit.
- **xlsx import guard,** run before exceljs reads the file. The sizes written in a zip are set by whoever made the
  file, so don't trust them: inflate the entries yourself to measure.
  - Parse the central directory with standard-library code.
  - Inflate each entry with `zlib.inflateRawSync(data, { maxOutputLength })`, which throws once the cap is passed.
    Stored entries are measured directly.
  - Refuse with 400 `bad_file` if:
    - there are more than 2,000 entries
    - any entry inflates past 50 MB
    - the total inflated size passes 100 MB
    - the file is ZIP64, encrypted, or uses a method other than stored or deflate
    - the central directory or a local header is malformed
- **Rows per import:** at most 5,000, otherwise 400.

## 7. Workspace export and delete (both modes)

- `GET /api/workspace/export` (manager) downloads `rostr-export-YYYY-MM-DD.zip` containing:
  - the database, made with `VACUUM INTO` a temp file
  - `employees.xlsx`, using the phase 2 export
  - `README.txt`, saying what the files are

  Before zipping, delete the `sessions` rows and the recovery-code hash from the temp copy.

  The zip is written with standard-library code (deflate via zlib), using a small zip writer.
- `POST /api/workspace/delete { password, company_name }` (manager). The `company_name` must be typed exactly, as a
  guard against a mistake.
  - **`local`:**
    1. Stop the backup timer.
    2. Close the database. Windows can't rename a folder with an open file (EBUSY).
    3. Move the data folder to `<data>/../Rostr-deleted-YYYYMMDD-HHmmss`. Nothing is erased; that folder is the undo.
    4. Open a fresh empty database in place through the db holder, so setup is reachable at once with no restart.
       Tests remove the moved folder afterwards.
  - **`hosted`:** see section 8.

## 8. Hosted workspaces (3b)

- **Config:** env `ROSTR_MODE=hosted`, `ROSTR_PUBLIC_HOST=rostr.zainrasheed.com`, `ROSTR_DATA=/srv/rostr` and
  `ROSTR_SIGNUP=invite` (or `open`). The server still listens on `127.0.0.1:<port>`, and nginx proxies to it.
- **Host guard:** `Host` must equal `ROSTR_PUBLIC_HOST`. `Origin` on writes must be `https://ROSTR_PUBLIC_HOST`. Trust
  `X-Forwarded-For` only from 127.0.0.1, and only its last entry, for rate limits.
- **Registry database** `<data>/host.db`:
  - Table `workspaces`: `id`, `slug` (unique, 3 to 30 of `[a-z0-9-]`, not reserved such as `api`, `admin` or `www`),
    `company_name`, `created_at`, `deleted_at`, `purge_after`.
  - Table `invites`: `code_hash`, `created_at`, `used_at`, `workspace_id`.
- **Each workspace** has its own folder `<data>/ws/<id>/` holding `rostr.db` and `backups/`. The folder uses the
  numeric id, never the slug.
- **URLs:** every workspace route lives under `/w/:slug/api/...`. The router strips the prefix, resolves the
  workspace, and runs the same handlers with that workspace's database. Database handles are cached: at most 50 open,
  the least recently used closed first.
- **Session cookie:** `Path=/w/<slug>/`, and the session is stored in that workspace's database, so a session can't
  cross workspaces.
- **`POST /api/signup { invite_code?, slug, company_name, weekly_off_days, admin }`** creates the workspace and runs
  that workspace's setup (section 1) in one go.
  - When `ROSTR_SIGNUP=invite`, a valid unused invite code is needed.
  - It is rate limited per IP: 3 an hour.
  - It returns `{ slug, recovery_code }`.
- **Host admin CLI** (`node server/admin.js ...`), run on the server only, with no HTTP route:
  - `invite` prints a new invite code
  - `list` shows the workspaces
  - `reset-password <slug> <username>` prints a temporary password
  - `purge` deletes workspaces past `purge_after`
- **Workspace delete (hosted):** sets `deleted_at` and `purge_after` to 7 days later, and blocks every login. Undo is
  `POST /api/workspace/restore` with the manager password before `purge_after`. The data folder is erased only by the
  `purge` command.
- **Backups:** the same as section 5, per workspace. A host-level nightly copy of `<data>` to another disk is an ops
  task, written in the deploy notes, not built here.
- **Privacy:** the server never logs request bodies or query strings, since `q=` and `f.*` carry names and ID
  numbers. Logs hold only the method, the URL pathname (with the slug), the status and the time taken.

## Rule for all of phase 3

No env flag, header, query parameter or route in server code may skip setup, login or role checks. Tests reach a
working state through `POST /api/setup` and `POST /api/login`, or setup with `lock: false` in `local` mode. Phase 1
and 2 tests are updated to do the same.

## Tests

**3a:**
- **Setup:** setup runs once and then answers 409. Routes answer 409 `setup_required` before setup. The recovery code
  works once and is then replaced.
- **Login:**
  - Passwords are hashed with scrypt, and the stored format is checked.
  - A bad username and a bad password give the same 401.
  - The lock blocks every route without a session. With the lock off, requests act as the manager.
  - Cookie flags in each mode.
  - The session slides, logout works, and an expired session is refused.
  - A password change ends the user's other sessions.
- **Rate limit:** the 6th attempt gives 429, and a success resets the count.
- **Roles:** for each role, one allowed and one refused route in each permission row. The last manager can't be
  removed.
- **Headers:** present on every response.
- **Backups:**
  - an automatic backup is made at start and the newest 14 are kept
  - a manual backup works
  - a restore makes a pre-restore backup and brings the data back
  - a bad name (`../x`, an absolute path, the wrong pattern) gives 400 or 404
  - after a restore, old sessions are gone, the old recovery code fails, and requests work with no restart
  - a restore with an open WAL brings back the backup's data exactly
  - a backup from a newer schema is refused
- **Limits:**
  - an employee over the limit gives 409
  - the zip guard refuses an entry whose header claims to be small but inflates past the cap, too many entries,
    ZIP64 and a malformed directory, and accepts a normal xlsx
  - a supervisor import with a new field, site or list value gives 400 `needs_manager`
  - an import over the row limit gives 400
- **Workspace:**
  - the export zip opens and holds the three files
  - in `local` mode, delete moves the folder, and the very next request gets `setup_required` with no restart
  - the export zip has no sessions and no recovery hash
  - delete is refused without the right password and company name

**3b:**
- **Host guard:** a wrong Host or Origin gives 403.
- **Signup:** invite mode refuses a missing or used code, and the slug rules are checked.
- **Isolation:**
  - a session from workspace A gets 401 on workspace B
  - the same employee id in A and B returns different data
  - the cookie path is per workspace
- **Database cache:** opening 51 workspaces closes the least recently used, and it still works when reopened.
- **Delete:** delete blocks login, restore before purge works, and purge removes the folder.
- **Admin CLI:** each command, run in a child process against a temp data folder.
- **Logs:** a captured log line contains no body, query string or name.
- **Deactivation:** deactivating a user ends their session at once.
