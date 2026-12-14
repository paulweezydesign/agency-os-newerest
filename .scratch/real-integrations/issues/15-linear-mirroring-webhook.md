# 15 — Linear mirroring and webhook

**What to build:** Tasks mirror to Linear when it is connected, and changes made in Linear come back through a verified webhook (ADR-0003).

**Blocked by:** 02 — Slack adapter and notifier (done), 07 — Linear adapter (done)

**Status:** done (pull request #38, merged December 10)

**Owns:** `src/lib/linear/` except the client files, `src/app/api/webhooks/linear/`, and `src/lib/webhooks/` (all files), where this package builds the webhook event ledger that the Stripe and Monday.com webhooks reuse. In `src/app/api/webhooks/webhook-routes.test.ts`, only the Linear cases.

- `get-linear-runtime.ts` uses `getLinearClient()` and `getSlackNotifier`.
- Outbound mirroring is fail-open. A provider failure is written to the sync log with a new outcome `error` and the Task save still succeeds. When Linear is not connected, nothing is mirrored and nothing is logged.
- Verify the signature header and the timestamp field Linear documents, over the raw body. Use the payload's record of previous values to tell which fields changed.
- The webhook event ledger in `src/lib/webhooks/`: a port with an in-memory implementation beside it and a Mongoose implementation with a unique index on provider and event id, shared contract tests in `testing/`, an opt-in MongoDB test. Each event moves from started to finished. A finished event that arrives again is acknowledged and changes nothing; an event that was started but never finished may be applied again. Keep `rejectUnconfiguredWebhook` for the Stripe and Monday.com routes until their packages replace it.
- The webhook route answers 503 when its secret is not set, refuses a bad or stale signature before parsing, de-duplicates through the event ledger, and applies only the fields that changed in Linear. A status with no AgencyOS equivalent is logged as a conflict and changes nothing. A title or description edit is logged as `rejected-field`, as today.
- Applying an inbound change must not push back to Linear.
- From the Linear adapter review: build a new `getLinearClient()` per unit of work (per Task save or webhook delivery), because each client caches the team's workflow states for its own lifetime. `with-linear-task-sync.ts` currently lets sync errors fail the Task save; make it fail-open. The adapter raises a `LinearClientError` with outcome `unknown` when a saved issue sits in a state type the mirror does not cover (backlog, triage, canceled, duplicate): record it in the sync log as an error and do not retry.

- [ ] A Task save with Linear failing still succeeds and leaves an `error` sync log
- [ ] A status-only change in Linear leaves the AgencyOS assignee untouched
- [ ] A replayed or stale event changes nothing
- [ ] Invalid events never initialise storage
- [ ] Own tests, `npx tsc --noEmit` and `npx eslint` on the owned files pass
