# 31 — Keep a tracker-only status when another field is mirrored

**What to build:** Stop a whole-Task push from overwriting a tracker status AgencyOS does not hold. Found by Copilot on pull request 39 (thread 4879846561) and confirmed by an independent verifier with a probe; deferred because it changes the outbound push core and both adapter ports, and needs one decision for both the cross-tracker hop and plain AgencyOS saves.

**Blocked by:** 30 (same push functions)

**Status:** needs-triage

**The defect.** Every push sends status, assignee, title and description. A Monday.com item at a status with no AgencyOS equivalent (Stuck), or a Linear issue in a state type AgencyOS does not map (canceled, backlog, triage), is logged as a conflict and the Task keeps its status. The next push of that Task, whether from an AgencyOS save or from a change mirrored from the other tracker, writes the Task's status over it: Stuck becomes "Working on it", a canceled issue reopens. No AgencyOS data is lost, but the docs say an unmapped state "changes nothing".

**To decide first:** field deltas or whole-state pushes. Whole-Task pushes are what make "the other tracker catches up on the next save" true. Options: (a) pass the changed fields through `mirrorTask` and both push functions for the cross-tracker hop only, and document that an AgencyOS save still reasserts the status; (b) do the same for AgencyOS saves, and replace the catch-up with something else (ticket 30's pending re-sync, or a periodic reconcile); (c) keep whole-Task pushes but never write a status over an unmapped one unless the Task's status changed since the last push (needs the last pushed status stored per tracker).

**Also needed whichever is chosen:** when status is not sent, `updateItem` (`monday-http-client.ts`) and `updateIssue` (`linear-http-client.ts`) must accept an unmapped status in the provider's answer instead of throwing after the write; today that is pinned by adapter tests and would log the assignee write as an error.

**Tests:** `src/lib/tasks/cross-tracker-mirroring.test.ts` with a scripted provider that holds an unmapped status: an assignee-only event from one tracker leaves the other's Stuck or canceled status alone and logs success; a status-only event sends only status; a Task with no record in the other tracker is still created whole; the echo tests still pass. Adapter tests for the partial update.
