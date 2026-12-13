# Rostr updates: spec

Owner rule 2026-12-09 (`~/.claude/rules/app-updates.md`): every app tells users when a newer version exists and helps them update. Never silently. Designs: `design/screens/18a`–`18g` (approved 2026-12-09).

## Version

- The running version is `app/package.json` `version`. The server reads it once (`require('../package.json').version`), so esbuild bundles it into the exe. It is never typed in a second place.
- Settings → Updates shows it.

## Release feed

HTTPS JSON. Default URL: `https://github.com/zairasheedapps/rostr/releases/latest/download/latest.json` (the public repo; no release is published yet, so the check finds nothing until the first one). Managers can change it in Settings (`settings.update_feed_url`).

```json
{
  "version": "0.2.0",
  "minimum_version": "0.1.0",
  "required_reason": "Rostr 0.1.0 has a security problem in how it checks sign-ins.",
  "notes": ["Week view for leave", "Import reads more Excel date formats"],
  "url": "https://github.com/zairasheedapps/rostr/releases/download/v0.2.0/Rostr-0.2.0.exe",
  "sha256": "64 hex chars",
  "size": 36805632,
  "page": "https://github.com/zairasheedapps/rostr/releases/tag/v0.2.0"
}
```

Parsing is strict. The feed is ignored, quietly, with the error kept for Settings, if any of these fail:

- `version` and `minimum_version` (optional) are `x.y.z` numbers.
- `url` and `page` are `https:`.
- `sha256` is 64 hex characters.
- `size` is a positive integer of at most 300 MB.
- `notes` is at most 10 strings of at most 200 characters.
- `required_reason` is at most 300 characters.
- The body is at most 64 KB, and the fetch gives up after 10 s.

Version compare is numeric per part. Anything else is invalid, never "newer".

## Check

- **When.** 15 s after the server starts, then every 24 h (an `unref` timer). Managers can also press "Check now".
- **What is sent.** A plain GET with `User-Agent: Rostr/<version>`. No query string, cookies, company name, user or employee data.
- **Off switch.** `settings.updates_auto` (default on). When off, the timer makes no request. "Check now" still works, because the manager asks for it.
- **Failure.** Offline, a timeout, a bad status or an invalid feed: logged once, kept as `last_error`, nothing shown to users. The app keeps working.
- **State.** The state lives in server memory: `{ latest, checked_at, last_error, dismissed, download }`. `checked_at` is also saved to `settings.update_checked_at`.

## Who sees what

| State | Managers | Supervisors and viewers |
|---|---|---|
| Newer version (`version > current`) | Banner 18a on every screen: notes, "Later", "Update" | Nothing |
| "Later" | Banner hidden until the server restarts (next launch), and still shown in Settings | Nothing |
| Below `minimum_version` | Sheet 18b with no close button. It shows `required_reason`, and the only button is "Back up and update" | Slim note: "Rostr needs an update. Ask a manager." The app still works |
| Check failed or feed invalid | Shown only in Settings → Updates ("Couldn't check: …") | Nothing |

Never blocking: the required sheet appears only after a check succeeds. Offline, the app always works.

**Escape from the required sheet.** Once an update attempt has failed (download, hash or install), the required sheet also offers "Open release page" (the feed's `page`) and "Close". "Close" lasts until the next launch. A manager is never locked out by a network that blocks the download.

**Hosted mode below the minimum version.** Hosted mode has its own sheet. It shows the reason and "Ask whoever runs your Rostr server to update it", with "Release notes" and "Close". It can always be closed.

## Update (local exe)

All steps run on the server, and the page polls `GET /api/updates` every second while it runs:

1. **Backup.** `backup.make(app, 'pre-update')`. This is a new kind: the last 5 are kept, `NAME_RE` gains `pre-update`, and the Backups list labels it "Before an update". The sheet shows the real name `backup.make` returns, for example `rostr-2026-12-09_091402-pre-update.db`. If the backup fails, stop. Nothing is downloaded.
2. **Download.** Only from the feed's `url`, and only over HTTPS. Redirects are followed only to `https:` (at most 5 redirects; GitHub redirects to its CDN). The file is saved as `<data>/updates/Rostr-<version>.exe.part`. It is hashed while streaming and the size is capped at `size` + 1 MB. Cancel aborts the download and deletes the `.part` file.
3. **Verify.** The SHA-256 must equal the feed's `sha256`. On a mismatch, delete the file and show error 18e ("File check failed … nothing was installed"). If it matches, rename the file to `.exe` and show 18d.
4. **Install.** Only after the manager taps "Restart and install".

**What the check proves.** The SHA-256 comes from the same feed as the URL. It proves the download is complete and uncorrupted. It does not prove who made the file. Authenticity rests on HTTPS to the feed host until releases are code-signed. The UI therefore says "Checking the download", not "genuine".

### Install choice for v1: self-replace, with the old exe kept

The data lives in `%LOCALAPPDATA%\Rostr`, apart from the exe, so the new exe needs no installer. The server:

1. Writes a short `<data>/updates/swap.cmd` with fixed paths.
2. Starts it detached and hidden.
3. Closes the database and exits.

The script then:

1. Waits for Rostr's PID to end, for at most 30 s.
2. Renames `Rostr.exe` to `Rostr.old.exe`.
3. Moves the new exe into place.
4. Starts it.

If either move fails, it puts the old exe back and starts that instead. DB migrations already run on start.

**Why this and not "open the download":** it is one tap for the manager, it keeps the old exe for going back, and it touches only two files next to the exe.

**Partly proven.** `scripts/swap-check.js` runs the real `swap.cmd` end to end. It uses a stand-in `Rostr.exe` (a copy of node.exe that lives 3 s) and the same spawn options as production. It checks that the script waits for the PID, keeps `Rostr.old.exe` and moves the new exe in.

Not proven yet: the SEA-specific parts (`isSea()` inside the real exe, and the new exe opening on the same data). The first real release must be test-installed by hand before it goes out.

**Build requirement.** The future full-app exe build must keep `node:sea` external (`--external:node:sea`), the same as `node:sqlite`. If esbuild strips the prefix, `isSea()` is always false, and the exe silently falls back to "Show the file". The build must check that the bundle still contains `node:sea`.

**Fallback.** The fallback is used when the exe folder can't be written (for example under Program Files) or when Rostr is not a packaged exe (`node:sea` `isSea()` is false, as in `npm start` dev runs). In that case "Restart and install" becomes "Show the file": the verified exe opens selected in Explorer, with the note "Close Rostr, then run this file."

### "What's new" after an update

At start, the server compares `version` with `settings.last_run_version`. If the version is higher, the server saves the new value, and managers see banner 18g once, with notes from the bundled `app/release-notes.json` (`{ "0.2.0": ["…"] }`). "Got it" hides it. This works in local and hosted mode.

## Hosted mode (`ROSTR_MODE=hosted`)

- No download and no install routes: they return `404 not_available`.
- The check still runs, unless it is off. Managers see banner 18a, with "Release notes" (the feed's `page`) in place of "Update", plus "Later". The text says to update the server, and the operator does the upgrade.
- After the server is updated, banner 18g shows (as above).

## Microsoft Store copy (`server/store.js`)

- Detected when the exe runs from `WindowsApps` (`ROSTR_STORE=1/0` overrides it for tests).
- The Store installs, updates and removes the app, so Rostr skips its own installer (`install.action` returns `run`) and never checks the feed (`startTimer` returns at once). Settings > Updates just says the Store keeps Rostr up to date.
- Download, cancel and install return `404 not_available`; a required update can always be closed, and the sheet points to the Store instead of offering "Update".
- "What's new" (18g) still works after a Store update, because it only compares versions.

## API

| Method | Path | Role | Does |
|---|---|---|---|
| GET | `/api/updates` | any | Managers get the full state: current, latest, required, notes, checked_at, last_error, dismissed, download progress, auto, feed_url, can_self_install, whats_new. Others get only `{ required }` |
| POST | `/api/updates/check` | manager | Checks now and returns the state |
| POST | `/api/updates/dismiss` | manager | "Later" (in memory until restart) or "Got it" for what's new |
| PUT | `/api/settings/updates` | manager | `{ auto, feed_url }`. `feed_url` must be `https:` |
| POST | `/api/updates/download` | manager | Backup, then download and verify. Refused while one is already running |
| POST | `/api/updates/cancel` | manager | Stops the download |
| POST | `/api/updates/install` | manager | Self-replace and exit, or `{ reveal: path }` in fallback mode |

## Files

- New: `server/updates.js` (feed parsing, version compare, check, timer, download, verify, swap), `web/js/updates.js` (banner and sheets, and the Settings section via a hook), `release-notes.json`, `tests/updates.test.js`, `scripts/ui-check-updates.js` (Playwright against a local mock feed), `web/css/updates.css`.
- Small edits to existing files:
  - `server/api.js`: the routes.
  - `server/app.js`: start and stop the timer.
  - `server/backup.js`: the `pre-update` kind.
  - `web/screens/settings.js`: the Updates section.
  - `web/index.html`: the script tag.

## Test HTTPS

Production code has no `http:` bypass.

- **Unit tests:** they use a committed long-expiry self-signed certificate and key in `tests/fixtures/` (for `127.0.0.1`). The tests pass `ca` as an argument to the internal fetch function. It is not a setting.
- **Playwright run** (`scripts/ui-check-updates.js`): it starts the server in the same process, with the same test-only `ca`, and the mock feed on `https://127.0.0.1:<port>`.

## Tests

- **Feed parsing:** a good feed; a missing or bad `version`; `http:` url; bad `sha256`; oversized notes; a body over 64 KB.
- **Version compare:** `0.10.0 > 0.9.9`, equal versions, invalid input.
- **Minimum version:** current below the minimum gives `required: true`, and equal to it gives false.
- **Download:** a good file from a local HTTPS mock (self-signed, with the test's own trust) gives the `.exe` and a matching hash. A SHA-256 mismatch is refused and leaves no file. A pre-update backup exists before the download starts.
- **Off switch:** with `auto` off, the timer makes no request. The mock counts requests.
- **Privacy:** the mock records the request. It has no query string or cookie, and the User-Agent is `Rostr/<version>`.
- **Roles:** a supervisor gets only `{ required }`, and gets 403 on check, download and install.
- **Hosted:** download and install return 404.
- **UI (Playwright, headless, muted):** a mock feed. The banner appears; Later hides it; Update leads to the ready sheet; the required sheet has no close button; the error sheet shows on a bad hash; the off switch is in Settings. Screenshots in light and dark.

## Not in v1

- Code signing (the swap will check the signature once we sign).
- Delta updates.
- Rollback from the UI: `Rostr.old.exe` stays beside the exe for a manual rollback.
- Update channels.
