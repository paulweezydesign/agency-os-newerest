# 31 — Keep a tracker-only status when another field is mirrored

**What to build:** Stop a whole-Task push from overwriting a tracker status AgencyOS does not hold. Found by Copilot on pull request 39 (thread 4879846561) and confirmed by an independent verifier with a probe; deferred because it changes the outbound push core and both adapter ports, and needs one decision for both the cross-tracker hop and plain AgencyOS saves.

**Blocked by:** 30 and 32 (same push functions; landed in 75ab5c5 and b10d1b6)

**Status:** ready-for-agent (option c chosen, December 11)

**The defect.** Every push sends status, assignee, title and description. A Monday.com item at a status with no AgencyOS equivalent (Stuck), or a Linear issue in a state type AgencyOS does not map (canceled, backlog, triage), is logged as a conflict and the Task keeps its status. The next push of that Task, whether from an AgencyOS save or from a change mirrored from the other tracker, writes the Task's status over it: Stuck becomes "Working on it", a canceled issue reopens. No AgencyOS data is lost, but the docs say an unmapped state "changes nothing".

**To decide first:** field deltas or whole-state pushes. Whole-Task pushes are what make "the other tracker catches up on the next save" true. Options: (a) pass the changed fields through `mirrorTask` and both push functions for the cross-tracker hop only, and document that an AgencyOS save still reasserts the status; (b) do the same for AgencyOS saves, and replace the catch-up with something else (ticket 30's pending re-sync, or a periodic reconcile); (c) keep whole-Task pushes but never write a status over an unmapped one unless the Task's status changed since the last push (needs the last pushed status stored per tracker).

**Also needed whichever is chosen:** when status is not sent, `updateItem` (`monday-http-client.ts`) and `updateIssue` (`linear-http-client.ts`) must accept an unmapped status in the provider's answer instead of throwing after the write; today that is pinned by adapter tests and would log the assignee write as an error.

**Tests:** `src/lib/tasks/cross-tracker-mirroring.test.ts` with a scripted provider that holds an unmapped status: an assignee-only event from one tracker leaves the other's Stuck or canceled status alone and logs success; a status-only event sends only status; a Task with no record in the other tracker is still created whole; the echo tests still pass. Adapter tests for the partial update.

**Decided: option (c).** Keep whole-Task pushes, but send the status only when the Task's status differs from the status AgencyOS last pushed to that tracker and the tracker accepted.

**Owns:** `src/lib/tasks/` (repository port, both repositories, model, contract and their tests, `cross-tracker-mirroring.test.ts`), `src/lib/linear/` (`linear-client.ts`, `linear-http-client.ts`, `push-task-to-linear.ts`, `testing/`, and their tests) and `src/lib/monday-sync/` (`monday-client.ts`, `monday-http-client.ts`, `push-task-to-monday.ts`, `testing/`, and their tests). Not the inbound apply functions or webhook handlers unless a test there must change, not Stripe or policy gates, not `docs/`, `CONTEXT.md` or `.scratch/`.

**Design.**
1. **Stored per tracker, out of the Task type**, like ticket 32's Linear match: the status AgencyOS last pushed to Linear and to Monday.com, written in the same storage write that finishes or links that push (`finishTrackerPush` / `completeTrackerLink`), only by the push holding the claim and only after the tracker carried out the call. Absent means unknown (Tasks not pushed since this change): the push sends the status, as today.
2. **Push:** a create always sends the status. An update sends it only when the Task's status differs from the stored one for that tracker, or none is stored. Everything else (title, description, assignee) is sent as today. This applies to every push: an AgencyOS save, the cross-tracker hop, and ticket 30's push again for a save that waited.
3. **Adapters:** when the status was not sent, an unmapped status in the provider's answer is not an error: the port answers it as `null` (or an equivalent that says "a status AgencyOS does not map"), and the push logs its success entry as today. When the status was sent and the answer holds an unmapped status, it stays an error. No request is added; check the scripted-fetch request lists.
4. **Semantics to keep and document:** a tracker-only status (Monday.com's Stuck, a canceled or backlog Linear issue) now survives pushes of other fields, and is replaced only when the Task's status changes in AgencyOS or through the other tracker. A failed status push stores nothing, so the next push sends it again ("catches up on the next save" still holds). The first push of a Task after this deploys sends its status once, as today.

**Tests (in addition to those above):** both push suites: an assignee-only save leaves an unmapped tracker status alone and logs success; a status change in AgencyOS is sent and replaces it; a failed status push is retried on the next save; the stored value is written only by the claim holder after a successful call and never by the other tracker's push; ticket 30's push again for a waiting save does not resend an unchanged status. Adapter tests for an update without status whose answer holds an unmapped status, and for a status that was sent but answered unmapped. The repository contract on both repositories (MongoDB through the wrapper). Ticket 30's and ticket 32's seeded interleaving tests must keep passing.

**Docs (coordinator):** `docs/integrations.md` (the Linear and Monday.com paragraphs that say a tracker-only status lasts until the Task is next mirrored) and the matching known gap in `docs/webhook-safety.md`.
