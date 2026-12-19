# Private beta follow-ups

**Status:** open. These tickets were written on December 14, after the private-beta readiness work merged in pull request #40.

## What this is

The private beta is one allowlisted operator signing in with GitHub, working with real Clients, Projects and Tasks. Some outside services are on: [What ships](../../docs/ship-checklist.md#what-ships) lists them. Nothing is sent automatically, and no payment is live. `docs/release-v1.md` defines it and `docs/ship-checklist.md` says where it stands and what only the owner can do.

The readiness work checked the app in a browser, on a production build, against a database with access control on, and by reading every route's access check. It fixed what blocked the beta. It also turned up smaller faults that were left alone. Each one is a ticket in `issues/`.

## How the tickets were written

For tickets 01 to 14, one agent checked each suspected fault against the code and wrote the ticket. A second agent then tried to disprove every claim and corrected or removed what did not hold. Tickets 15 and 16 came later, from the independent checks of the audit fix and the agent chat fix, and ticket 17 on December 15 from the independent check of ticket 10; they say so, and were not re-checked by a second agent. A ticket states only what was read in the code on December 14, with `path:line` citations. Code moves, so re-read the cited lines before acting on one.

Tickets 01, 06, 09, 10, 11, 13 and 17 are resolved: ticket 13 on December 14, ticket 11 on December 15 by pull request #43 on `main`, and tickets 01, 06, 09, 10 and 17 on December 15 on the follow-up branch. The other ten are open.

On December 15 the follow-up branch took in `main` (up to `e89ce49`), and `docs/ship-checklist.md` grew. A ticket's `docs/ship-checklist.md:<line>` points at the version of December 14 (`git show e1b8397:docs/ship-checklist.md`); find the cited text by its words in today's version.

## Reading a ticket

- **Status** uses the labels in `docs/agents/triage-labels.md`. `ready-for-agent` means the fix is fully specified. `needs-triage` means the owner has a choice to make first. `ready-for-human` means only a person can do it.
- **The fault** says whether it can happen in the beta as it ships, or only once a service that was off is switched on. That was judged on December 14, when every outside service was off. Some are on now ([What ships](../../docs/ship-checklist.md#what-ships)), so a fault tied to one of them can happen in the beta.
- None of these blocks the first operator. A ticket that should be done before a second person is invited, or before a named service is switched on, says so.

## Not here

- The steps only the owner can do before the beta opens: `docs/ship-checklist.md`.
- Tracker and payment follow-ups from the integrations work: `.scratch/real-integrations/issues/` (tickets 34 to 39 are still open).
