# Rostr phase 4: build the UI from the approved screens

Screens approved by the owner 2026-12-09: `../design/screens/01-14`, styles `../design/rostr.css` (+ the base CSS it imports), logo `../brand/purple-orange/`.

## How it is built

- Plain HTML, CSS and JavaScript in `app/web/`. No framework, no build step, no new dependency: the exe stays small and anyone can read the code.
- One page (`index.html`) with a hash router (`#/dashboard`, `#/employees`, ...). Each screen is one file in `web/screens/`, which draws itself from the API.
- The server serves `web/` as static files (same origin, so the session cookie just works). `/api/*` is unchanged.
- The design CSS is copied into `web/css/` as is. The mockup-only rules (`data-shot`, `.modal{position:absolute}`) are dropped.
- DM Sans font file shipped with the app (OFL licence), not loaded from Google, so it works offline.
- Dark mode: the 🌙 button toggles `body.dark-mode`, saved per device; the first open follows the system setting.
- Naming (owner 2026-12-09): "employee" everywhere, for people and in the code: screens, Excel sheets and file names, error messages, code, database tables (`employees`, `employee_id`, renamed from `workers` by migration 4) and API paths (`/api/employees`, `/api/export/employees`, `/api/import/employees/*`). Only the base CSS keeps its old `worker-*` class names.
- Custom fields: one renderer turns `/api/schema/:entity` into form inputs and table columns, so new fields need no code.

## Steps (each ends with tests passing and PNGs of the real app, light and dark, sent in chat)

| Step | Screens | Server work |
|---|---|---|
| 4a Shell | 01 setup, 02 sign in, header + tabs, dark mode, Lock | static file serving |
| 4b Employees | 04 employees (views, columns, filters), 05 side panel, 12 bulk select + Undo | bulk update endpoint with undo; saved views stored per user |
| 4c Daily work | 03 dashboard + Needs attention, 06 daily log, 07 leave week view, 08 manpower | none expected |
| 4d Settings and extras | 09 field editor + date reminders, 10 import, 11 Ctrl+K, 13 first-run checklist + sample data, 14 share report | sample data loader; reminder days on date fields |

- Share report (14): the server builds the text, the page offers Copy and Print. Nothing is sent anywhere.
- Undo (12): the bulk change returns an undo token valid for a short time; Undo replays the old values.

## Checks

- A Playwright script clicks through every screen in the real app (headless, muted), checks text and layout in code, and saves PNGs to `app/docs/shots/`.
- Keyboard: Tab order, Ctrl+K, Esc closes panels. Screen reader labels on icon buttons. Text wraps instead of being cut off.
- The existing 75 tests stay green; new server endpoints get tests.

## Not in this phase

Hosted workspaces (3b), the public repo, the showcase site, the exe icon and the SmartScreen check.

Commits: one per step, each only after the owner says yes.
