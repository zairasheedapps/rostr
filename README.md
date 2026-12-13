<p align="center"><img src="docs/shots/readme-logo.svg" width="88" alt="Rostr"></p>

<h1 align="center">Rostr</h1>

<p align="center">Open-source manpower management for construction sites and offices: your employees, sites, shifts, leave and daily attendance, in one app you host yourself.</p>

**Status:** v1 in progress (Windows app first). Free and open source under the MIT licence.

## Screenshots

| Dashboard | Employees | Employee panel |
|---|---|---|
| ![Dashboard](docs/screenshots/01-dashboard.png) | ![Employees](docs/screenshots/02-employees.png) | ![Employee panel](docs/screenshots/03-employee-panel.png) |

| Daily log | Manpower | Import | Custom fields |
|---|---|---|---|
| ![Daily log](docs/screenshots/04-daily-log.png) | ![Manpower](docs/screenshots/05-manpower.png) | ![Import](docs/screenshots/06-import.png) | ![Custom fields](docs/screenshots/07-custom-fields.png) |

The screenshots use the built-in sample company (Northwind Builders), whose people and numbers are invented.

## What it does

- **Employees:** a list with your own views, columns and filters, a side panel per employee, and bulk changes with Undo.
- **Your own fields:** add fields to employees, sites and vendors with no code (text, number, date, dropdown, yes/no, phone, email, photo). One field list drives the form, the table, the filters, the search, and Excel export and import.
- **Sites and manpower needs:** how many people each site needs per position, how many are deployed, and the gap.
- **Daily log:** attendance entered by a manager, present or absent, with a remark.
- **Leave:** requests, a week view, and overlap warnings.
- **Dashboard:** totals, who is on leave, open seats, people leaving in the next 30 days.
- **Reports:** Excel export and import, a printable day report, and a shareable text summary.
- **Users and roles:** manager, supervisor and viewer.
- **History:** every change to status, site, position or shift is kept as an event.

## How to run it

Rostr is one Node.js server. It needs **Node.js 24 or newer** (it uses the built-in `node:sqlite`, so there is nothing else to install).

```sh
npm install
npm start
```

Then open **http://127.0.0.1:8765**. The first run shows a setup wizard: your company name, your working week, and your manager account. Rostr generates its own secrets, so there is no config file to edit.

Data is stored in one SQLite file:
- Windows: `%LOCALAPPDATA%\Rostr\rostr.db`
- Set `ROSTR_DATA` to use another folder.
- `PORT` changes the port.

## The Windows app

`npm run build` makes `dist/Rostr.exe` (about 90 MB, the Node runtime inside, no console window): a single exe with the Rostr icon. Double-click it and it opens Rostr in an Edge app window (or your default browser). Data stays in `%LOCALAPPDATA%\Rostr`.

- The exe is **not signed yet**, so Windows SmartScreen shows "Unknown publisher" the first time. The Microsoft Store release avoids that (Microsoft signs Store packages); the owner decided on the Store on 2026-12-13.
- Updates: Rostr checks the release feed at start and once a day (in Settings > Updates you can also check now). A new version shows a banner ("Rostr 0.2.0 is ready", Update / Later); if the release sets a minimum version, the update sheet can't be closed. It backs up your data first, then downloads, checks the file and installs. Updates are published from the repo: `npm run release -- --notes "Week view; Faster import"`.

## Microsoft Store

The Store version is an MSIX package: the Store installs it, updates it and removes it (no self-install, no self-update, no SmartScreen). The code notices it runs from `WindowsApps` (`server/store.js`) and turns its own installer and updater off.

1. Reserve the name in [Partner Center](https://partner.microsoft.com/) (publisher: Azen Studios) and copy the Identity Name, Publisher and Store ID from the Product identity page into `tools/store-identity.json`.
2. `npm run build`, then `npm run msix` (needs Python with Pillow, and the Windows SDK's `makeappx`). This makes `dist/Rostr.msix`; the Store signs it.
3. Upload `dist/Rostr.msix` in Partner Center with the listing (screenshots, description, age rating, privacy) and submit.

## Releasing an update

1. Bump the version: `npm version patch --no-git-tag-version` (or `minor` / `major`), then commit.
2. `npm run release -- --notes "What changed; Another line"` builds the exe, writes `latest.json`, checks it with the app's own parser, and creates the GitHub release with both files (`--dry-run` first if you like).
3. Add `--minimum 0.1.0 --reason "Why it is required"` when older versions must update before they can go on.

The app reads `https://github.com/zairasheedapps/rostr/releases/latest/download/latest.json`, so it sees the release on its next check (restart the app to see it at once).

## How it is built

- `server/`: the Node server. `api.js` routes, `db.js` the SQLite schema and migrations, `records.js` generic CRUD, `fields.js` the custom-field engine, plus one file per area (`employees` via `records`, `attendance`, `leaves`, `manpower`, `dashboard`, `export`, `import`, `auth`, `backup`, `updates`...).
- `web/`: plain HTML, CSS and JavaScript, no framework and no build step. One page with a hash router and one file per screen in `web/screens/`.
- `tests/`: `node --test`. Run `npm test`.
- `scripts/`: Playwright checks that click through the real app and save screenshots to `docs/shots/`, and `exe-check.js`, which tests the built exe.
- `docs/`: the phase specifications (`PHASE1-SPEC.md` ... `PHASE4-PLAN.md`, `UPDATES-SPEC.md`).

## Develop

```sh
npm test                 # the server tests
npm run build            # dist/Rostr.exe
node scripts/ui-check.js # screenshots (needs Playwright)
node scripts/exe-check.js # test the built exe end to end
```

## Privacy

Rostr runs on your own machine and makes no analytics calls. The only network request is the update check (HTTPS to the release feed), and you can ignore updates entirely.

## Licence

MIT. See [LICENSE](LICENSE).
