# 14 — Nobody has tried the app with a screen reader or on a real phone

**What to build:** A person walks the beta's main flows with a screen reader and on a real touch phone, and writes down what fails. The automated browser check cannot do this.

**Status:** ready-for-human (only a person can hear a screen reader and use a touch screen)

**Found:** December 14, during the private-beta readiness work (accessibility pass). Already a known limit in `docs/ship-checklist.md:151`.

**The gap.** The UI check (`scripts/ui-check/README.md`) already measures, in both themes at 1280x800 and 390x844: axe-core WCAG 2.0-2.2 A and AA rules, Tab order and unreachable controls, focus indicator contrast, sideways scrolling (also at 320 px), cut-off content, tap targets under 24x24 px, page title, one `h1`, heading levels, one `main`, `lang` (README "What it checks", items 1-4). It says itself that it "is not a screen reader test" and "not a substitute for trying the pages by hand, with the keyboard, a screen reader, zoom and a phone" (README "What it cannot do"). It also runs only on `next dev` in desktop Chromium. So nobody knows what a screen reader announces, whether live messages are read, or how the pages behave with touch, a soft keyboard and system text size. Release blocker line `docs/release-v1.md:23` is about keyboard, mobile layout, focus and contrast; this ticket is the human half of it.

**In the private beta:** yes. The one operator may use either. Worst outcome: a flow that cannot be finished, for example an approval whose result is never announced, so the operator does not know whether an email was denied.

**What to do.** On the hosted beta (production build, the real GitHub sign-in), with a test Client whose name says it is a test.

Tools, at least one of each kind:
- VoiceOver with Safari on macOS.
- VoiceOver with Safari on an iPhone.
- NVDA with Firefox or Chrome on Windows.
- TalkBack with Chrome on an Android phone.
- On each phone, also: system text size at its largest, and landscape.

Flows (from "Minimum functional acceptance", `docs/release-v1.md:8-15`, and the ten-minute check, `docs/ship-checklist.md:87-103`):
1. Sign in with GitHub from `/dashboard`, and sign out (steps 3, 4, 10).
2. Create a Client with a contact email; find it in the list; open it (step 6).
3. Create a Project under it; add a Task; move the Task to "In progress" with the "Move to" buttons. After a move, focus is meant to follow the Task to its new column (`src/app/dashboard/projects/[projectId]/task-board.tsx:22-31`): does the screen reader say where it went?
4. Submit a form with a mistake the browser does not catch, for example a Project whose end date is before its start. Is the error read out, and where does focus land? (Fields are cleared today; ticket 11.)
5. Run the pipeline with a lead score of 70; open the approval queue; press Approve (refused while email is off) and then Deny (step 8). Are the outcomes read (`src/app/dashboard/policy-gates/decision-buttons.tsx:81`)?
6. Queue a client email from the approval queue (`src/app/dashboard/policy-gates/request-client-email-form.tsx:58`).
7. Record a spend on a Project.
8. Send a message to the Project Manager chat. The reply streams into a `role="log"` held busy until it ends (`src/app/dashboard/agents/project-manager/project-manager-chat.tsx:99-104`): is it read once, complete, and is an error read?
9. Switch the theme and reload (step 9). On a phone, check the fixed theme button (`src/components/theme-toggle.tsx:43`) does not cover a field or button while typing with the soft keyboard open.

For each flow and tool, write down:
- Done or not done, and where it stopped.
- Anything announced wrongly, twice, or not at all (results, errors, page changes, button names).
- Where focus went after each action.
- On the phone: anything too small to tap, hidden by the keyboard or the theme button, cut off at large text, or needing a hover.
- Device, OS version, browser and screen reader version.

Put the notes under `## Comments` in this file, one line per problem, with the page address. File each real problem as its own ticket in `.scratch/private-beta/issues/`.

**How to prove it.** This ticket is done when every flow above has a result for each of the four screen reader setups and both phones, and each problem found has its own ticket.

**Not in this ticket.** Anything the automated check already measures (listed above). The client portal (no Client is invited; ticket 12). Zoom to 400 % on desktop and Windows high-contrast mode, which are worth a later pass.

## Comments

- December 19: email (Resend) is now connected on the hosted beta, so in flow 5 Approve is no longer refused: it sends a real email to the test Client's contact address. Give the test Client an address you control and leave it in the pipeline form, as steps 6 to 8 of the ten-minute check in `docs/ship-checklist.md` do. An approved email cannot then be denied, so try Deny on the email flow 6 queues.
