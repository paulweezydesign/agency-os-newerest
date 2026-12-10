# 16 — Monday mirroring and webhook

**What to build:** Tasks mirror to Monday when it is connected, and changes made in Monday come back through a verified webhook (ADR-0003).

**Blocked by:** 02 — Slack adapter and notifier, 08 — Monday adapter, 15 — Linear mirroring and webhook, 14 — Stripe webhook and Deposit records (for the event ledger)

**Status:** ready-for-agent

**Owns:** `src/lib/monday-sync/` except the client files, `src/app/api/webhooks/monday/`, `src/lib/tasks/get-task-service.ts`.

- `get-monday-runtime.ts` uses `getMondayClient()` and `getSlackNotifier`.
- Outbound mirroring is fail-open. A provider failure is written to the sync log with a new outcome `error` and the Task save still succeeds. When Monday is not connected, nothing is mirrored and nothing is logged.
- Answer Monday's challenge request, and verify the token Monday signs with the app's signing secret on every event. Monday's documentation says only that "some" webhook requests carry a JWT (https://developer.monday.com/api-reference/reference/webhooks). Establish which webhooks are signed: if a webhook created on a board without an app is not signed, the route must still refuse unsigned events, and the documentation in package 18 must tell the owner how to create a signed one. Never accept an unsigned event.
- `get-task-service.ts` mirrors to each tracker that is connected: none, either, or both.
- The webhook route answers 503 when its secret is not set, refuses a bad or stale signature before parsing, de-duplicates through the event ledger, and applies only the fields that changed in Monday. A status with no AgencyOS equivalent is logged as a conflict and changes nothing. A title or description edit is logged as `rejected-field`, as today.
- Applying an inbound change must not push back to Monday.
- From the Monday.com adapter review:
  - Tasks saved while the in-memory client ran may hold `mondayItemId` values such as `mon-3`. The real adapter refuses them before sending. Treat a Task whose id is not a Monday item id as unlinked and create a new item.
  - `MondayClientError.code` carries Monday's `extensions.code`. An item deleted in Monday answers `ResourceNotFoundException`: create a new item and relink the Task, and log it.
  - The adapter refuses a title over 255 characters or a description over 2,000, which would block the status and assignee mirror for that Task. Truncate the mirrored copy instead (AgencyOS stays the system of record), and compare inbound title and description edits against the truncated copy, so a long Task does not log a rejected edit on every event.
  - `getMondayClient()` returns a client that rejects with `IntegrationNotConfiguredError` when Monday is not connected: skip mirroring entirely in that case, with no sync log entry.

- [ ] A Task save with Monday failing still succeeds and leaves an `error` sync log
- [ ] A status-only change in Monday leaves the AgencyOS assignee untouched
- [ ] A replayed or stale event changes nothing
- [ ] Invalid events never initialise storage
- [ ] Own tests, `npx tsc --noEmit` and `npx eslint` on the owned files pass
