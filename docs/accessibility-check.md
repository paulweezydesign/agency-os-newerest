---
title: "Accessibility check"
---

This is the evidence for the release gate in [release-v1.md](release-v1.md):
"Validate keyboard navigation, mobile layouts, focus, and AA text contrast in
both themes."

## What is checked, and how

A browser check opens every page state it knows in Chromium, in the dark and
the light theme, at a desktop size (1280 x 800) and a phone size (390 x 844).
It runs the app locally with `next dev`, on its own test database, with no
provider key set. [What it checks in detail](https://github.com/paulweezydesign/agency-os-newerest/blob/main/scripts/ui-check/README.md).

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
"Minimum functional acceptance" list ([what it checks](https://github.com/paulweezydesign/agency-os-newerest/blob/main/scripts/ui-check/smoke/README.md)).

## Result

From the full run of December 15, 13:58 to 14:04 UTC, on the merge of
`main` into the branch, before it was committed as `293094f` and merged to
`main` in pull request #48, Chromium 158.0.8127.88.

- 63 page states x 2 themes x 2 sizes = 252 page checks. Every state opened.
- No axe violation at level A or AA, no best-practice finding, no sideways
  overflow at 1280, 390 or 320 px, no small tap target, no console error, no
  outside request, and no failed request other than the ones a state fails
  on purpose, such as a form sent with a refused value.
- Keyboard: 3,900 Tab stops. None unreachable, unnamed, stuck or under the
  theme button. The faintest focus indicator measured 5.04:1 in dark and
  7.22:1 in light.
- axe could not decide the contrast of two arrows, both hidden from screen
  readers. One is the `→` between the two dates, on the four portal states
  that show a Project's timeline. It has the colour of the sentence around it
  and was measured by hand from the computed styles: 12.13:1 in dark, 7.58:1
  in light. The other is the `←` of the "All projects" link, on the three
  states that show one Project in the portal. It has the colour of the link's
  own text, which axe passed.

| Page | States checked | Dark, desktop | Light, desktop | Dark, phone | Light, phone |
| --- | --- | --- | --- | --- | --- |
| Home (`/`) | home | 0 | 0 | 0 | 0 |
| Sign-in | signin, signin-wrong-password, signin-github, signin-github-failed | 0 | 0 | 0 | 0 |
| Payment pages | pay-thank-you, pay-cancelled | 0 | 0 | 0 | 0 |
| Page not found | not-found | 0 | 0 | 0 | 0 |
| Dashboard | dashboard | 0 | 0 | 0 | 0 |
| Audit log | audit-log-empty, audit-log, audit-log-older, audit-log-details-open, audit-log-filtered, audit-log-no-match | 0 | 0 | 0 | 0 |
| Clients list | clients-empty, clients-form-error, clients-list | 0 | 0 | 0 | 0 |
| Client page | client-new, client, client-pipeline-run, client-form-errors, client-dry-run, client-dry-run-no-contact, client-dry-run-paused, client-dry-run-completed | 0 | 0 | 0 | 0 |
| Project page | project-empty, project, project-form-errors, project-figma-refused, project-design-review-unreachable, project-sow-queued, project-sow-refused | 0 | 0 | 0 | 0 |
| Approval queue (policy gates) | gates-empty, gates-form-error, gates-pending, gates-denied, gates-approval-refused, gates-dry-run-approved | 0 | 0 | 0 | 0 |
| Connections | connections | 0 | 0 | 0 | 0 |
| Agents | agents, agent, agent-chat-failed, agent-chat-cut-off, agent-chat-empty-reply | 0 | 0 | 0 | 0 |
| Project Manager chat | project-manager, project-manager-chat-failed, project-manager-chat-canned-reply, project-manager-chat-cut-off, project-manager-chat-empty-reply | 0 | 0 | 0 | 0 |
| Operator pilot | pilot-empty, pilot-form-error, pilot-list, pilot-lead, pilot-lead-form-error, pilot-lead-draft, pilot-lead-declined, pilot-lead-approved | 0 | 0 | 0 | 0 |
| Client portal | portal-empty, portal, portal-project, portal-review-rejected, portal-review-error | 0 | 0 | 0 | 0 |

The numbers are problems found in that column, over all the states of the row.

### After merging `main` (December 15)

The branch then took in what had reached `main` since pull request #40,
including `main`'s own audit log page (#44) and forms that keep what was typed
when a save fails (#43). The two audit log pages became one. The run above is
of that merged tree, every state included. Before it, the audit log states and
the dashboard alone had been run on the merged tree (13:36 UTC, 28 page
checks, 0 problems).

A request that did not go through now shows "The save did not go through.
Check your connection and try again." in the form's usual error element,
instead of the error page. The check does not reach that message: it needs a
dropped connection.

### December 19

Whole runs made for ticket 03, which gave every page a Content-Security-Policy,
opened all 63 states (252 page checks) with no console error, and the smoke
test passed 43 checks of 43. The runs found one problem, which the code
without that ticket's change showed too: at 320 px the Project Manager page
was 342 px wide, because its chat header kept the agent's name and both its
buttons, What I know and New chat, on one line (WCAG 1.4.10, Reflow). Commit
`cbf36be` lets the header and its buttons wrap. The five Project Manager states
were then checked again and showed no problem, in both themes, at 1280, 390
and 320 px.

A whole run at `09c5622`, the last code commit of the December 19 work
(December 20, 00:18 to 00:23 UTC, Chromium 158.0.8127.88), then opened all 63
states (252 page checks) and found no problem, and the smoke test passed 43
checks of 43.

### December 20

A whole run at `a39e65e`, the last code commit of the December 19 and 20 work
(18:30 to 18:35 UTC, Chromium 158.0.8127.88, a clean checkout), opened all 63
states (252 page checks) and found no problem. Its self-test passed, and the
smoke test passed 43 checks of 43. The code commits after `09c5622` add a
`max` to the Request deposit form's amount field and change what happens when
an audit entry cannot be written.

### Checked by hand

- In the run on the merged tree, the screenshots looked at were the form
  errors of the Client page (dark, desktop), the Project page (light desktop
  and dark phone) and an operator pilot lead (dark, phone), and the audit log
  (an entry opened, light desktop; the older page, dark phone). Each value the
  state typed is still in its field after the error: the lead score 150, the
  repository "not a repository" and the pilot score 500. The fields the state
  left empty stay empty. Each error sits on its own row inside its form on
  the Client and Project pages, and above the forms on the pilot lead page,
  as the other form errors do. On the audit log each entry has its
  plain-words heading ("Task created: Audit task 50", "Client created: Audit
  Example") over the Action, When, Who, Result, Concerns and Correlation id
  rows; long ids wrap on the phone and nothing scrolls sideways.
- All 208 screenshots of the December 14 run before the beta additions were
  looked at, dark and light, desktop and phone: no clipped text, overlapping
  controls, unreadable table or half applied theme was seen. For the new
  states, the screenshots looked at were the audit log (newest page, older
  page and an entry opened, dark desktop, light desktop and both phones), a
  cut-off agent reply (light desktop), an empty Project Manager reply (dark
  phone) and the design review that could not reach AgencyOS (light desktop):
  long ids wrap inside their column, the incomplete reply keeps its text above
  "Incomplete: the reply stopped here.", and nothing scrolls sideways.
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
- The self-test, run again on December 15 on the merged tree, still reports
  each of its 17 built-in defects and none of its 10 sound controls.

### Smoke test

December 15, 14:05 to 14:07 UTC, on the same merged tree as the full run:
42 checks, 0 failed. Creating a Project left exactly one `projects.create`
entry. The app's server tried no request to a host other than loopback.

### The error pages

The error pages (`src/app/error.tsx` and `src/app/global-error.tsx`) are not
in the check, because only a page that fails shows them. They were checked in
a private copy of the tree with `/pay/cancelled` made to throw and, while a
cookie was set, the root layout made to throw, in both themes at both sizes:
no axe, keyboard, focus, layout or heading problem. The only finding was the
console error of the error thrown on purpose. Focus was on the heading
"This page could not be shown", and with the cause removed, "Try again"
brought back the page that had failed (the payment page, and the home page
after the root layout failed). `next dev` also prints the error, with its
message, in the browser console and in its own overlay. Next.js documents
that a production build sends the browser only a generic message and the
digest; no production build was checked here.

To see them yourself, in a copy of the repository, not in your own checkout:
add `throw new Error("test")` to the body of a page component (for example
`src/app/pay/cancelled/page.tsx`) for `error.tsx`, or to `RootLayout` in
`src/app/layout.tsx` for `global-error.tsx`, then run `npm run dev` and open
that page at `http://localhost:3000`. Close Next's error overlay to see the
page under it, or run `npm run build` and `npm start` to see only the page.

## Fixed

In the accessibility pass merged in pull request #40: the theme's colours,
field edges and focus outline in both themes; the theme button's name and the
space it covers; names of repeated buttons and links; labels and "(required)"
on fields; form errors as alerts tied to their fields; focus after a form is
sent; tap targets and reflow on the phone; and a page-not-found page with a
heading and a `main`.

In the last verification (commit `b147bdd`):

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
  ([ticket 13](https://github.com/paulweezydesign/agency-os-newerest/blob/main/.scratch/private-beta/issues/13-opened-at-127-0-0-1-the-app-redirects-to-localhost.md)).
  The two chat failure states now show the app's own refusal while no model
  key is set.

In the beta additions (commit `34ab8aa`):

- The audit log page: a labelled correlation id field in a plain form, each
  entry's status in words ("Succeeded" or "Failed"), its time in a `<time>`
  element, "Input and result" in a native `<details>` whose summary names the
  entry, and long ids and JSON that wrap at 320 px.
- The error pages: one `main`, one `h1` that takes focus, and the digest as
  the only detail of the error.
- The design review form says when AgencyOS could not be reached or the
  server answered with an error page, keeps what was typed, and keeps focus
  on its button while it sends. Both chats keep the text of a reply that was
  cut off and say in text that it is incomplete, and say "(No reply)" for an
  empty one.
- The Record spend and Bind GitHub repo fields are marked invalid only when
  their value was refused. "Nothing was saved because the audit log could
  not be written" is still tied to the field and announced, but no longer
  marks the field invalid.

In the merge with `main` (December 15):

- The audit log page: each entry is an `h3` with a plain-words name, such as
  "Client created: Acme Co", then a definition list: Action (the tool name in
  `code`), When (a `<time>` in UTC), Who, Result ("Succeeded" or "Failed" in
  words), Concerns (links to the Client and the Project, and the Task id as
  text) and Correlation id (a link that filters the list). "Input and result"
  stays in a native `<details>`; its summary's screen-reader text names the
  entry by that heading and its time. The page links sit in a `nav` labelled
  "Audit log pages".
- Forms keep what was typed when a save fails (`main`'s #43). On Record spend
  and Bind GitHub repo the field is still marked invalid only when its value
  was refused; a request that did not go through does not mark it.

In the check itself (commit `b2e8c5f`), after the whole runs with the beta
additions showed them:

- Every whole run counted one request "still open after 15 seconds" against
  the `project-empty` state. The request was not that page's: the page being
  left sent it while the next page was loading, and the browser ended it
  without reporting it. The check now ignores what the page being left sends
  from the moment the next document is requested (`checks/console.mjs`, with
  unit tests). Three whole runs since have no such finding.
- One whole run could not open `portal-empty`: two first visits to the client
  portal at the same moment both tried to create the example Client, and the
  page crashed on the second. The app's helper now returns the Client the
  other visit created (`src/lib/portal/ensure-seed-client.ts`). This path
  exists only in local development.

In the agent chat header (commit `cbf36be`, December 19):

- The chat header and its What I know and New chat buttons wrap, so on a
  narrow screen the buttons move under the agent's name and the Project
  Manager page no longer scrolls sideways at 320 px.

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
  - a SOW under Delivery artifacts in the portal: the portal shows a SOW only
    once its send was approved and Resend accepted the email;
  - a connected service and its Test connection button on the connections page;
  - an approval that succeeds or fails at Resend or Stripe;
  - a real agent reply, a reply while it streams, and AI draft suggestions:
    they call a model. The canned, empty and cut-off replies are made by the
    check in the browser, and the design review that cannot reach AgencyOS
    is failed by the check in the browser;
  - the Linear sync log with entries, and a design review with a Figma link;
  - the operator pilot's "storage is unavailable" messages, the app's error
    pages, and the "Nothing was saved because the audit log could not be
    written" message: each needs a failing database or a crashing page. The
    error pages were checked by hand (see "The error pages" above). The audit
    message uses the same error element as the form's other errors, which the
    check covers;
  - the alert above the Task board's columns, shown when a move is refused or
    is saved without its audit entry: it needs a failing database or a Task
    that is no longer there;
  - "The save did not go through", which needs a request that is dropped;
  - the browser's own validation bubbles on required fields;
  - `DryRunWorkflowForm`, which no page renders.
- **Development server only.** The check runs `next dev`, not a production
  build. The development server's Content-Security-Policy also allows eval
  and inline styles, so a violation that only the production policy raises
  does not show here
  ([Response headers](private-beta-auth.md#response-headers)).

## Repeating the check

1. Start a local MongoDB and set `MONGODB_TEST_URI` as above.
2. Run `npm run ui:check -- --out <folder>` (about seven minutes) and read
   `<folder>/summary.md`. It lists each problem with the page states, themes,
   sizes and source file it was found in.
3. Look at the screenshots in `<folder>/screenshots`: the check cannot judge
   whether a layout is usable.
4. Run `npm run ui:check:self-test` after changing the check itself.
5. Add a row to the table above for each new page, with its states.
