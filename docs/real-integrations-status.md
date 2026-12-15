# Real integrations: what is done and what is left

Updated December 14, 2026. This covers the work that replaced AgencyOS's in-memory stand-ins with real services ([ADR-0010](adr/0010-real-integrations-no-stand-ins.md)), and the fixes after it. Each piece of work has a ticket in `.scratch/real-integrations/issues/`; the ticket's status line says where it stands.

The private beta ships with every one of these services switched off. What stands between the code and that beta, and the steps only the owner can do, are in [the ship checklist](ship-checklist.md). Nothing on this page has to be finished first.

## Done, on `main`

- **Pull request #38 (merged December 10, `641c877`): real services, off until configured.** Every stand-in became a real adapter that does nothing until its server environment variables are set: email through Resend, Deposits through Stripe Checkout and its webhook, notices through Slack, agent pull requests through GitHub, Task mirrors to Linear and Monday.com with their webhooks, Figma links, web research through Exa, and OpenAI. Design reviews, change requests, UAT checklists and the knowledge base are stored in MongoDB instead of server memory. Approvals perform the real action or refuse, and the connections page shows which services are set up. Tickets 01 to 19.
- **Pull request #39 (merged December 12, `e0ee0cc`): fixes from the reviews.** The findings of the automated reviews of #38, its final review and Copilot's four reviews (tickets 20 to 29). Three findings that needed a design change were built too: pushes of one Task to a tracker go one at a time, in the order the Task was saved (ticket 30); Linear's echo of an AgencyOS reassignment is recognised without asking Linear (ticket 32); and a Checkout Session AgencyOS could not record is expired at once (ticket 33). Before the merge, its head passed typecheck, lint and the full test suite against MongoDB on a clean checkout (2,393 tests). Production deployed it in all three Vercel projects.

## Done, waiting in the open pull request

- **Ticket 31: a tracker-only status stays when another field is mirrored** (`cc23efa`). A status AgencyOS has no equivalent for, such as Monday.com's Stuck or a canceled Linear issue, is no longer overwritten by the next push of another field. Every write that changes a Task's status is counted, so the change still reaches both trackers. It was built, reviewed and attacked in three rounds. The last attack fixed one more case, a status reported by a deleted issue or item that was kept for the record that replaced it, and found two narrow races that need ticket 35's version check.
- **CodeQL code scanning** (`5b93092`), the scanner the owner chose. It scans the JavaScript and TypeScript code and the workflow files on pull requests and pushes to `main`, and weekly.
- **Ticket 35's design** (`6adb374`): the owner chose option 2, recognising a tracker's echo of AgencyOS's own push by the record's version.
- This document, and the status lines of tickets 01 to 29, which still read "ready-for-agent".
- The branch passes typecheck, lint and the full test suite against MongoDB on a clean checkout (2,523 tests).

## Left to do

1. **Ticket 35, by version.** Each push stores the tracker record's `updatedAt` from the provider's answer; an event that arrives while a push of that Task is live is answered with 503 so the tracker resends it; an event that is not newer than what AgencyOS last pushed or applied changes nothing. It closes the lost save, the late retry and the flicker described in the ticket, and the two races ticket 31's last stress check left. Build it after ticket 31 lands, because both change the same files.
2. **One combined review** of everything since Copilot's last review: tickets 30 to 33, ticket 31 and CodeQL. Fix what it confirms.
3. **Ticket 34.** One read-only query on Production for knowledge documents an operator stored under a `research:` sourceId before #39. The expected result is none; the ticket holds the query.

## Waiting on the owner

- **GitHub Actions is locked for an account-level reason.** No job has started since `7db991b`: Verify AgencyOS, CodeQL and the Copilot reviews. Until December 14 every commit was checked locally instead (typecheck, lint and the full suite on a clean checkout; the tests that need MongoDB were run against a local replica set for each change that touches stored data), and every Vercel preview build of the branch that ran to its end passed `npm run build` (lint, typecheck, tests, production build). Since December 15 the checks run on CircleCI instead (`.circleci/config.yml`, pull requests #45 and #46): lint, typecheck, the full suite against MongoDB 7.0.50 and the production build on Node 22 and 24, on every push. The Actions verify workflows were removed; only CodeQL is left on Actions. Once the account is unlocked, re-run the failed CodeQL jobs on the newest commit of `main`.
- **Which service to switch on first.** Recommended: Resend, then Stripe in test mode. The variables for each service are in [Connecting outside services](integrations.md).
- **Merging the open pull request.** Merging to `main` redeploys Production.
- **Running ticket 34's query.**

## Before relying on each service

Each service needs one real test with real credentials, because no adapter has made a live call yet. The checks are listed per service under "Live checks still to do" in [Connecting outside services](integrations.md). Also check the functions' maximum duration on Vercel: a push to Linear can take a little over two minutes while Linear is failing, and a push stopped part-way holds that Task's pushes to that tracker back for 5 minutes.

## Known limits

The gaps that remain by design, and why, are listed in [Webhook safety, known gaps](webhook-safety.md#known-gaps) and in each ticket's "Left open" notes. The main ones: a late tracker event can overwrite a newer status until ticket 35 is built; a tracker-only status is still replaced in a few narrow races; and nothing alerts an operator when a paid Stripe session matches no Deposit request.
