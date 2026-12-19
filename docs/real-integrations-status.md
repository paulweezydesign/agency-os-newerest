---
title: "Real integrations: what is done and what is left"
---

Updated December 19, 2026. This covers the work that replaced AgencyOS's in-memory stand-ins with real services ([ADR-0010](adr/0010-real-integrations-no-stand-ins.md)), and the fixes after it. Each piece of work has a ticket in `.scratch/real-integrations/issues/`; the ticket's status line says where it stands.

Which of these services are on for the private beta is in [What ships](ship-checklist.md#what-ships). What stands between the code and that beta, and the steps only the owner can do, are in [the ship checklist](ship-checklist.md). Nothing on this page has to be finished first.

## Done, on `main`

- **Pull request #38 (merged December 10, `641c877`): real services, off until configured.** Every stand-in became a real adapter that does nothing until its server environment variables are set: email through Resend, Deposits through Stripe Checkout and its webhook, notices through Slack, agent pull requests through GitHub, Task mirrors to Linear and Monday.com with their webhooks, Figma links, web research through Exa, and OpenAI. Design reviews, change requests, UAT checklists and the knowledge base are stored in MongoDB instead of server memory. Approvals perform the real action or refuse, and the connections page shows which services are set up. Tickets 01 to 19.
- **Pull request #39 (merged December 12, `e0ee0cc`): fixes from the reviews.** The findings of the automated reviews of #38, its final review and Copilot's four reviews (tickets 20 to 29). Three findings that needed a design change were built too: pushes of one Task to a tracker go one at a time, in the order the Task was saved (ticket 30); Linear's echo of an AgencyOS reassignment is recognised without asking Linear (ticket 32); and a Checkout Session AgencyOS could not record is expired at once (ticket 33). Before the merge, its head passed typecheck, lint and the full test suite against MongoDB on a clean checkout (2,393 tests). Production deployed it in all three Vercel projects.
- **Pull request #48 (merged December 15, `9e742f1`)** brought the rest of the branch to `main`, among it:
  - **Ticket 31: a tracker-only status stays when another field is mirrored** (`cc23efa`). A status AgencyOS has no equivalent for, such as Monday.com's Stuck or a canceled Linear issue, is no longer overwritten by the next push of another field. Every write that changes a Task's status is counted, so the change still reaches both trackers. It was built, reviewed and attacked in three rounds. The last attack fixed one more case, a status reported by a deleted issue or item that was kept for the record that replaced it, and found two narrow races that need ticket 35's version check.
  - **CodeQL code scanning** (`5b93092`), the scanner the owner chose. It scans the JavaScript and TypeScript code and the workflow files on pull requests and pushes to `main`, and weekly.
  - **Ticket 35's design** (`6adb374`): the owner chose option 2, recognising a tracker's echo of AgencyOS's own push by the record's version.

## Built, not yet on `main`

- **Ticket 35, the Linear half** (December 15). A push Linear carried out keeps the issue's `updatedAt` from Linear's answer, beside the Task, when that answer shows the Task's assignee and status as pushed. Linear's webhook ignores a change that is not newer than it (200 `ignored`, no sync-log entry), and holds a change back while a push of the Task to Linear is under way: up to 2 seconds, then 503 so that Linear sends it again. A change no version can decide (no readable `updatedAt`, or a Task whose assignee matches no single Linear user) is applied at once, as before. This closes the lost save, the late retry of a change older than AgencyOS's last push, the flicker, and the second of ticket 31's two races, for Linear. It was built test first, reviewed for correctness and for concurrency, and fixed after the reviews. The full suite passes against MongoDB (3,540 tests), with typecheck and lint. What remains is in [Webhook safety, known gaps](webhook-safety.md#known-gaps).
- **The combined review of tickets 30 to 33 and 35** (December 15) found no blocker. Fixed with it: an approved gate whose records cannot be read after the claim is recorded failed, with nothing sent, instead of unknown; an approval whose error entry cannot be written still answers 502 or 503 and keeps its recorded outcome; the seeded tracker test exempts the known Monday.com echo gap at G9, which had failed 15 of 40,000 seeds of one scenario.
- **Ticket 35, the Monday.com half, is not built.** Monday.com's documentation gives no version AgencyOS can compare ([Tracker mirror: Monday.com](integrations.md#tracker-mirror-mondaycom)). It waits on live checks and an owner decision (below).

## Left to do

1. **Tickets 36 to 39**, from the combined review, each an owner decision: 36, a Linear state AgencyOS has no status for, set just before a push of another field, is ignored with nothing logged; 37, a Task save whose audit entry cannot be written reaches neither tracker; 38, a gate request whose log entry cannot be written answers 500 for a stored gate, and a retried Deposit request stores a second gate; 39, `POST /api/policy-gates` queues Deposits and emails that only approval refuses.
2. **Ticket 34.** One read-only query on Production for knowledge documents an operator stored under a `research:` sourceId before #39. The expected result is none; the ticket holds the query.
3. **Ticket 35's Monday.com half**, once the owner's live checks and decision below are in.

## Waiting on the owner

- **GitHub Actions is locked for an account-level reason.** No job has started since `7db991b`: Verify AgencyOS, CodeQL and the Copilot reviews. Until December 14 every commit was checked locally instead (typecheck, lint and the full suite on a clean checkout; the tests that need MongoDB were run against a local replica set for each change that touches stored data), and every Vercel preview build of the branch that ran to its end passed `npm run build` (lint, typecheck, tests, production build). Since December 15 the checks run on CircleCI instead (`.circleci/config.yml`, pull requests #45 and #46): lint, typecheck, the full suite against MongoDB 7.0.50 and the production build on Node 22 and 24, on every push. The Actions verify workflows were removed; only CodeQL is left on Actions. Once the account is unlocked, re-run the failed CodeQL jobs on the newest commit of `main`.
- **Ticket 35's open decisions, before Linear is switched on.**
  - Confirm two departures from the design: a change applied from Linear does not move the version (only pushes do), and a change waits up to 2 seconds (8 waits of 250 ms) before the 503.
  - Every push sends the Task's assignee, so an assignee change made in Linear while a push of the Task is under way is lost, or left apart until the next push. The proposed fix: send the assignee only when it changed since Linear last took it, as ticket 31 does for the status.
  - A held change can be applied after a newer one made in Linear. Versions per field (status and assignee) would close it.
  - Linear's live checks for the version check, among them whether Linear's resends carry a fresh `webhookTimestamp`. If they do not, a change held back during a push is lost; the fallback is to apply it by version once the wait runs out ([Tracker mirror: Linear](integrations.md#tracker-mirror-linear)).
  - For Monday.com: its live checks, and whether a change made in Monday.com in the same second as AgencyOS's push may be ignored, since every date Monday.com documents is in whole seconds ([Tracker mirror: Monday.com](integrations.md#tracker-mirror-mondaycom)).
- **Merging ticket 35 to `main`**, once it is in a pull request. Merging to `main` redeploys Production.
- **Running ticket 34's query.**

Decided by December 17, 2026: which service to switch on first. [What ships](ship-checklist.md#what-ships) lists what is on.

## Before relying on each service

Each service needs one real test with real credentials before you rely on it, the ones already on for the beta included ([What ships](ship-checklist.md#what-ships)). The checks are listed per service under "Live checks still to do" in [Connecting outside services](integrations.md). Also check the functions' maximum duration on Vercel: a push to Linear can take a little over two minutes while Linear is failing, and a push stopped part-way holds that Task's pushes to that tracker back for 5 minutes.

## Known limits

The gaps that remain by design, and why, are listed in [Webhook safety, known gaps](webhook-safety.md#known-gaps) and in each ticket's "Left open" notes. The main ones: a late Monday.com event can overwrite a newer change, and so can a late Linear event in the cases ticket 35 leaves open; a tracker-only status is still replaced in a few narrow races; and nothing alerts an operator when a paid Stripe session matches no Deposit request.
