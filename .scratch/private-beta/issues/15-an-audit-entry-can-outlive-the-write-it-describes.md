# 15 — An audit entry can outlive the write it describes, and a pipeline run that fails part-way has none

**What to build:** Make the audit log agree with the records in the two cases where it can drift: an entry that was stored although its write was taken back, and stage changes left by a pipeline run that failed before its entry.

**Status:** needs-triage (both are rare and need the database to fail at one exact moment; the owner decides whether either is worth the extra state)

**Found:** December 14, by the independent check of the audit fix and by its author. Not re-checked by a second agent: re-read the cited lines before acting.

**The fault.** A Client or Project write stores the record first and its audit entry second (`src/lib/agent-action-logs/write-entry.ts:51-84`).

1. **An entry for a write that was taken back.** If `actionLogs.append` throws, the write is undone and the caller is told nothing was saved (`write-entry.ts:72-83`). "Throws" includes the case where MongoDB stored the entry and only its answer was lost (a dropped connection after the insert). Then the record is deleted or put back, and the log still holds a `success` entry for it. `/dashboard/audit-log` shows that entry and links to the record's page (`src/app/dashboard/audit-log/audit-log-entry.tsx:29`, `:36`); for a deleted Client or Project the link leads to "not found". The operator was told nothing was saved, so a retry creates a second entry for the record that does exist. Nothing is lost; the log has one entry too many.
2. **No entry for a pipeline run that failed part-way.** An operator's run of the client pipeline writes its one `clientPipeline.run` entry after the run returns (`src/lib/client-pipeline/client-pipeline-api.ts:69-91`). A run that changes the Client's stage and then fails (a database error before the email gate is queued) throws before that point, so the stage change has no entry. Task writes behave the same way on a failure.

In the private beta: yes, both, but only when the database fails between two writes of one request. With one operator and a healthy database neither happens. Worst outcome: the audit log shows one write that did not last, or misses one stage change; the records themselves are right.

**The fix.** Options, cheapest first:
1. **Leave the code, say it in the document.** Add both cases to "Audit trail" in `docs/architecture.md`. Recommended for the beta.
2. **Check before undoing.** After a failed append, look the entry up by tenant and correlation id (`listByCorrelationId`); if it is there, treat the write as logged and keep the record. One more read on a path that is already failing, so it can fail too: then fall back to today's undo.
3. **One transaction for the record and its entry.** Closes both cases. Today only the bounded agent run uses transactions, and it needs a replica set for them (`docs/adr/0008-bounded-synthetic-agent-execution.md`); every other write in the app is a single write, so this would make a replica set a requirement for the core app too.
For case 2 alone: write a `clientPipeline.run` entry with status `error` in the handler's `catch`, naming what the service reports it changed. The pipeline service would have to return or attach that.

**How to prove it.**
- Case 1: in `src/lib/clients/client-service.test.ts`, make the log's `append` store the entry and then reject. Today the Client is deleted and the entry stays (assert the mismatch, then the fix).
- Case 2: in `src/lib/client-pipeline/lead-intake.integration.test.ts`, make the pipeline service fail after its first stage write and assert what the log holds.

**Not in this ticket.** Two spends recorded at once (ticket 09). The Deposit credit from Stripe's webhook (ticket 08). An entry that names the person rather than the role.

## Comments

- December 15, after the follow-up branch took in `main`: `main` had meanwhile written `clients.create` and `projects.create` entries in the API handlers, after the record and with no undo (pull request #44). The merge kept this ticket's design: the services write every Client and Project entry through `write-entry.ts`, and the handlers no longer append one of their own, so creating a Client or a Project leaves one entry, not two. The fault above stands as written. Lines moved: the pipeline now runs and then writes its entry at `src/lib/client-pipeline/client-pipeline-api.ts:64-88`, and the audit log page links to the Client and the Project at `src/app/dashboard/audit-log/audit-log-entry.tsx:32` and `:39`; the entry's heading is no longer a link.

