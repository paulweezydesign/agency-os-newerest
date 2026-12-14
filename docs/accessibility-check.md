# Accessibility check

This is the evidence for the release gate in [release-v1.md](release-v1.md):
"Validate keyboard navigation, mobile layouts, focus, and AA text contrast in
both themes."

## What is checked, and how

A browser check opens every page state it knows in Chromium, in the dark and
the light theme, at a desktop size (1280 x 800) and a phone size (390 x 844).
It runs the app locally with `next dev`, on its own test database, with no
provider key set. [What it checks in detail](../scripts/ui-check/README.md).

For each page state, theme and size it checks:

- every WCAG 2.x level A and AA rule of axe-core 4.14.1, text contrast
  included;
- the keyboard: it presses Tab through the whole page and records each stop.
  Each control must be reachable, have a name, show a focus indicator of at
  least 3:1, not be hidden under the fixed theme button, and not trap focus;
- the layout: no sideways scrolling at 1280, 390 and 320 px wide, nothing cut
  off, nothing under the fixed theme button, and tap targets of at least
  24 x 24 px on the phone;
- a page title, `lang`, one `main` and headings without skipped levels;
- console errors, page errors and failed requests. Requests to any other
  origin are refused and reported.

Commands, from the repository root, with a local MongoDB named in
`MONGODB_TEST_URI` (a loopback address and a database name containing `test`):

```sh
MONGODB_TEST_URI=mongodb://127.0.0.1:27017/agencyos_test npm run ui:check -- --out /tmp/ui-check
npm run ui:check:self-test
MONGODB_TEST_URI=mongodb://127.0.0.1:27017/agencyos_test npm run ui:smoke -- --out /tmp/smoke
```

The report is `summary.md` in the `--out` folder, with `report.json` and one
screenshot per page state, theme and size. `--only <text>` checks only the
states whose name contains the text (several, separated by commas). The self-test
needs no app and no database. The smoke test is the browser test of the
"Minimum functional acceptance" list ([what it checks](../scripts/ui-check/smoke/README.md)).

## Result

From the last full run, December 14, 16:05 to 16:11 UTC, on commit `94ad112`
with the uncommitted changes listed under "Fixed" below, Chromium
158.0.8127.88. The five portal states were checked again after the last change
to `src/app/(portal)/layout.tsx` (20 page checks, 0 problems).

- 52 page states x 2 themes x 2 sizes = 208 page checks. Every state opened.
- 0 problems of any impact: no axe violation at level A or AA, no
  best-practice finding, no sideways overflow at 1280, 390 or 320 px, no small
  tap target, no console error, no failed or outside request.
- Keyboard: 1,996 Tab stops. None unreachable, unnamed, stuck or under the
  theme button. The faintest focus indicator measured 4.32:1 in dark and
  7.22:1 in light.
- axe could not decide the contrast of one element, on the four portal states
  that show a Project's timeline: the arrow `→` between the two dates. It is
  hidden from screen readers and has the colour of the sentence around it. It
  was measured by hand from the computed styles: 12.13:1 in dark, 7.58:1 in
  light.

| Page | States checked | Dark, desktop | Light, desktop | Dark, phone | Light, phone |
| --- | --- | --- | --- | --- | --- |
| Home (`/`) | home | 0 | 0 | 0 | 0 |
| Sign-in | signin, signin-wrong-password, signin-github, signin-github-failed | 0 | 0 | 0 | 0 |
| Payment pages | pay-thank-you, pay-cancelled | 0 | 0 | 0 | 0 |
| Page not found | not-found | 0 | 0 | 0 | 0 |
| Dashboard | dashboard | 0 | 0 | 0 | 0 |
| Clients list | clients-empty, clients-form-error, clients-list | 0 | 0 | 0 | 0 |
| Client page | client-new, client, client-pipeline-run, client-form-errors, client-dry-run, client-dry-run-no-contact, client-dry-run-paused, client-dry-run-completed | 0 | 0 | 0 | 0 |
| Project page | project-empty, project, project-form-errors, project-figma-refused, project-sow-queued, project-sow-refused | 0 | 0 | 0 | 0 |
| Approval queue (policy gates) | gates-empty, gates-form-error, gates-pending, gates-denied, gates-approval-refused, gates-dry-run-approved | 0 | 0 | 0 | 0 |
| Connections | connections | 0 | 0 | 0 | 0 |
| Agents | agents, agent, agent-chat-failed | 0 | 0 | 0 | 0 |
| Project Manager chat | project-manager, project-manager-chat-failed, project-manager-chat-canned-reply | 0 | 0 | 0 | 0 |
| Operator pilot | pilot-empty, pilot-form-error, pilot-list, pilot-lead, pilot-lead-form-error, pilot-lead-draft, pilot-lead-declined, pilot-lead-approved | 0 | 0 | 0 | 0 |
| Client portal | portal-empty, portal, portal-project, portal-review-rejected, portal-review-error | 0 | 0 | 0 | 0 |

The numbers are problems found in that column, over all the states of the row.

### Checked by hand

- All 208 screenshots of the last run were looked at, dark and light, desktop
  and phone: no clipped text, overlapping controls, unreadable table or half
  applied theme was seen.
- Contrast of ten text elements picked at random across the dashboard, Client,
  Clients, connections and approval queue pages, in both themes, worked out
  from their computed colours: every one passed, from 6.77:1 (12 px grey
  text on white, light) to 16.71:1.
- Tab, stop by stop, with a screenshot of each focus stop: the sign-in page
  (light, desktop), a Client page (dark, desktop) and the approval queue
  (light, phone). Every stop in the app showed the pink focus outline, in an
  order that follows the page. The calendar button inside each date field
  shows Chromium's own focus ring. Next's development indicator, which is not
  part of the app, is a stop of its own in `next dev`.
- The self-test still reports each of its 17 built-in defects and none of its
  10 sound controls.

### Smoke test

On the same tree: 42 checks, 0 failed. The app's server tried no request to a
host other than loopback.

## Fixed

In the accessibility pass merged in pull request #40: the theme's colours,
field edges and focus outline in both themes; the theme button's name and the
space it covers; names of repeated buttons and links; labels and "(required)"
on fields; form errors as alerts tied to their fields; focus after a form is
sent; tap targets and reflow on the phone; and a page-not-found page with a
heading and a `main`.

In the last verification (uncommitted when this was written):

- The agent and Project Manager chats: a visible label on the message field,
  the conversation as a named log, errors as alerts, and a Send button that
  keeps focus while it sends.
- Long environment variable names on the connections page and the approval
  queue wrap only where they must.
- The sign-in fields' "(required)" is hidden from screen readers, as on the
  other forms, because the field already says it is required.
- The Record spend error sits on its own row under the field and button, like
  the other form errors. This includes "Nothing was saved because the audit
  log could not be written. Try again."
- The client portal no longer shows a band of another colour under the page
  in the dark theme.
- The check opens the app at `localhost` instead of `127.0.0.1`, so the page
  guard's redirects stay on the same origin
  ([ticket 13](../.scratch/private-beta/issues/13-opened-at-127-0-0-1-the-app-redirects-to-localhost.md)).
  The two chat failure states now show the app's own refusal while no model
  key is set.

## Exceptions

None. No WCAG A or AA problem is left open in the states the check reaches.

## Limits

- **Not a screen reader test.** Names, roles and live regions are checked by
  axe and by reading the code, not by listening with a screen reader. No real
  phone was used; the phone size is a 390 px wide desktop browser.
- **The client portal exists only in local development.** No hosted account
  can have the Client role, so the portal states run as the local seed client.
- **Only on the hosted site:** the GitHub sign-in round trip and the sign-in
  page as production shows it (GitHub button only, no local form).
- **Not reached by the check:**
  - a Deposit request (paid, processing, failed or expired) on the Project page
    and in the portal: it is stored only when a Deposit gate is approved with
    Stripe connected;
  - a connected service and its Test connection button on the connections page;
  - an approval that succeeds or fails at Resend or Stripe;
  - a real or streamed agent reply and AI draft suggestions: they call a model;
  - the Linear sync log with entries, and a design review with a Figma link;
  - the operator pilot's "storage is unavailable" messages, Next's error page,
    and the "Nothing was saved because the audit log could not be written"
    message: each needs a failing database or a crashing page. The audit
    message uses the same error element as the form's other errors, which the
    check covers;
  - the browser's own validation bubbles on required fields;
  - `DryRunWorkflowForm`, which no page renders.
- **Development server only.** The check runs `next dev`, not a production
  build.

## Repeating the check

1. Start a local MongoDB and set `MONGODB_TEST_URI` as above.
2. Run `npm run ui:check -- --out <folder>` (about five minutes) and read
   `<folder>/summary.md`. It lists each problem with the page states, themes,
   sizes and source file it was found in.
3. Look at the screenshots in `<folder>/screenshots`: the check cannot judge
   whether a layout is usable.
4. Run `npm run ui:check:self-test` after changing the check itself.
5. Add a row to the table above for each new page, with its states.
