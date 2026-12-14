# UI check

A local browser check of the whole AgencyOS interface. It starts the app with
`next dev`, signs in with the development seed accounts, creates Clients,
Projects and the rest through the app itself, and checks every page state in
both themes (dark and light) at two viewports (desktop 1280x800, phone
390x844). It writes what it finds to a folder. It does not fix anything.

## What it checks

For every page state, theme and viewport:

1. **axe-core.** The WCAG 2.0, 2.1 and 2.2 level A and AA rules. Best-practice
   rules are reported apart. Each violation keeps its rule, impact, help text
   and elements: a selector, a short HTML snippet and, for colour contrast,
   the two colours, the ratio found and the ratio required. What axe cannot
   decide is listed for a person to look at.
2. **Keyboard.** Tab from the top of the page until focus is back at the
   first stop, or 200 stops. It records the order (selector, role and
   accessible name), the controls Tab never reaches (links, buttons, fields,
   anything with `tabindex` or a click handler), stops without a name, and
   whether focus gets stuck. For each stop it compares the outline,
   box-shadow, border and background with and without focus, and measures
   the focus indicator against the colour around it (3:1 is the bar). It also
   notes a focused control that lies under a fixed element, such as the theme
   button.
3. **Layout.** The page scrolling sideways, at both viewports and at 320 px
   wide; elements cut off by the viewport; text or controls under a fixed
   element at the end of the page; on the phone viewport, tap targets smaller
   than 24 by 24 CSS px. A short link inside a sentence is reported as the
   lesser kind, because WCAG allows it.
4. **Page basics.** A title, exactly one `h1`, heading levels that do not
   skip, one `main` landmark, `lang` on `html`.
5. **Console.** Console errors, uncaught page errors, failed requests and
   error responses while the page loads and is used. The development server's
   hot-reload traffic is left out, and so are error responses a state causes
   on purpose (a form sent with invalid values). Requests to any other origin
   are refused and reported.
6. **Screenshots.** One full-page screenshot per page state, theme and
   viewport. The fixed theme button is drawn at the end of the page, where it
   sits once the page is scrolled to the bottom, so that it does not hide the
   content where the first screen ends.

Next's development indicator (the "N" button in `nextjs-portal`) is not part
of the app and is left out of every check.

## What it cannot do

- It is not a screen reader test. It reads names and roles the way axe
  computes them; it does not hear what a screen reader says.
- It is not a substitute for trying the pages by hand, with the keyboard, a
  screen reader, zoom and a phone.
- It checks the app as `next dev` serves it, not a production build.
- It sees only the page states listed in `states.mjs`. The report lists what
  a local run cannot reach and why, under "Not covered by this run".
- The source file and line in the summary come from a search for the
  element's class names and text. Read the line before trusting it.

## How it works

- `run.mjs`: the runner. It parses the command line, starts the app, walks
  the page states, writes the report and always cleans up.
- `states.mjs`: the page states, in order. Each has a name, who it runs as,
  how to get there and what must be on screen before the check.
- `checks/`: one module per check (`axe.mjs`, `keyboard.mjs`, `layout.mjs`,
  `basics.mjs`, `console.mjs`), and `dom.mjs` with the helpers they share in
  the page.
- `page-check.mjs`: runs every check on the page as it is, in one theme and
  viewport.
- `report.mjs`, `source.mjs`, `contrast.mjs`: findings, grouping, source
  lookup, the summary, and the contrast math.
- `self-test.mjs` and `self-test.html`: a page with known defects that every
  check must report.

It reuses `assertLocalContext` from `scripts/workflow-demo/config.mjs` and the
process and browser helpers from `scripts/workflow-demo/lifecycle.mjs`.

The app runs from a copy of the source in a temporary folder. It listens on
`127.0.0.1` and a free port and is opened as `http://localhost:<port>`,
because Next.js writes a `127.0.0.1` address as `localhost` in the page
guard's redirects. It runs with local demo sign-in (`NODE_ENV=development`,
`AGENCYOS_ENABLE_DEMO_AUTH=true`) and the local font mock. It is started
twice: once with the operator pilot on, once with the dry-run workflow on,
because the app turns the pilot off while the dry-run workflow is on. The
environment is an allowlist: no provider key or proxy setting from the shell
reaches the app, so no provider is connected and none is called. With no
model key the app refuses a chat message with a 503 before it builds an agent;
the two failed chat states show that refusal. The chat reply, empty reply and
cut-off reply states are answered by the check in the browser; those requests
never reach the app. The design review "unreachable" state fails its request in
the browser.

A request counts against a page state only if that page sent it. While the
next page loads, the page being left can still send one (a refresh after a
form, a prefetch); it ends with that page and is not counted
(`checks/console.mjs`).

### Adding a page state

Add an entry to `STATES` in `states.mjs`:

```js
{
  name: "clients-list",                       // unique; --only matches on it
  as: "operator",                             // "visitor", "operator" or "client"
  setup: async world => { /* create data with world.post(...) */ },
  path: "/dashboard/clients",                 // or world => `/dashboard/clients/${world.data.client.id}`
  act: async (page, world) => { /* fill a form, press a button */ },
  ready: page => page.getByRole("link", { name: "Northwind Example" }),
  expects: ["/api/clients"],                  // error responses this state causes on purpose
},
```

Only `name`, `as`, `path` and `ready` are required. `setup` always runs, also
when `--only` leaves the state out, so later states find their data.

## Running it

You need Node, the repository's `node_modules`, a Chromium for Playwright,
and a MongoDB server on loopback. The check never starts MongoDB itself.

Set `MONGODB_TEST_URI` to a database on that server whose name contains
`test`, for example `mongodb://127.0.0.1:27017/agencyos_test`. The check
refuses a server that is not on loopback, has credentials or options other
than `directConnection=true`. It creates two fresh databases of its own on
that server (`agency_uicheck_test_<id>` and
`agencyos_pilot_uicheck_test_<id>`) and drops them, and only them, at the end.
The runs so far used a single-member replica set.

```sh
MONGODB_TEST_URI=mongodb://127.0.0.1:27017/agencyos_test \
  node scripts/ui-check/run.mjs --out /tmp/ui-check
```

Options:

- `--out <folder>`: where the report goes. Required, except for `--self-test`.
- `--only <text>`: check only the page states whose name contains the text. Give
  several, separated by commas, to check the states that match any of them
  (`--only gates,connections`).
  The data they need is still created.
- `--themes=dark,light` and `--viewports=desktop,phone`: limit the run.
- `--chromium=<path>`: the Chromium to use instead of Playwright's own.
- `--no-sandbox`: start Chromium without its sandbox, for machines where the
  sandbox cannot run (some containers, running as root).
- `--self-test`: see below. It needs no app and no database.

The check refuses to run in a hosted or production shell (`NODE_ENV=production`,
`CI`, `VERCEL` and the like). Ctrl+C stops the app and the browser and drops
the databases before it exits.

The exit code is 0 when the run finished and wrote its report, whatever it
found. It is 1 when the check itself failed: the app did not start, a page
state could not be opened, or cleanup did not finish.

### On a machine with a Chromium build Playwright does not expect

If Playwright's own browser is missing and cannot be installed, point it at
the Chromium you have:

```sh
node scripts/ui-check/run.mjs --out /tmp/ui-check \
  --chromium=/opt/pw-browsers/chromium --no-sandbox
```

### The self-test

```sh
node scripts/ui-check/run.mjs --self-test
```

It loads `self-test.html`, a small page with known defects: low-contrast text,
a field without a label, a button without a name, controls Tab cannot reach,
a removed and a faint focus style, a 600 px wide block, a 12 px tap target, a
short link on its own line, a skipped heading level, content under a fixed
element and a console error. It fails unless every one of them is reported,
and also fails if a sound control on the page is reported. Run it after
changing a check, before trusting a clean result.

## The report

- `report.json`: one entry per page state, theme and viewport with everything
  each check found, the page states that could not be opened, what was not
  covered, and the grouped problems.
- `summary.md`: the unique problems grouped across page states, themes and
  viewports, most serious first. Each has the page states it appears on, one
  selector and snippet, and the source line it most likely comes from.
- `screenshots/`: `<state>--<theme>--<viewport>.png`, and
  `<state>--failed.png` for a state that could not be opened.
- `server-<profile>.log`: the output of `next dev`.
