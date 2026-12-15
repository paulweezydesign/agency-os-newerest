# 37 — A Task save whose audit entry cannot be written reaches neither tracker

**What to build:** Decide what a Task save does when its AgentActionLog entry cannot be written. Today the Task is stored, the save answers with an error, and neither Linear nor Monday.com is sent it, with nothing in the sync log.

**Blocked by:** none

**Status:** needs-triage (rare: it needs a storage failure between the Task write and its entry; the owner chooses between the options below)

**Found:** December 15, by the combined review of tickets 30 to 33 and 35 (finding T3), and confirmed by its verifier. It predates those tickets. `.scratch/private-beta/issues/15-an-audit-entry-can-outlive-the-write-it-describes.md:12` notes that "Task writes behave the same way on a failure", but not that the trackers miss the save.

**The defect.**
1. `src/lib/tasks/task-service.ts` writes the Task first (create `:66-73`, update `:100-104`), then appends its `tasks.create` or `tasks.update` entry (`:75-85`, `:110-120`), with no catch and no undo. Task writes do not go through `appendWriteEntry` (`src/lib/agent-action-logs/write-entry.ts`), so there is no undo and no `[audit]` line either.
2. `withTrackerMirrors` (`src/lib/tasks/with-tracker-mirrors.ts:21-30`) awaits the base call before it calls `mirror()`. When the append throws, no mirror starts: no push to Linear or Monday.com and no sync-log entry.
3. `handleUpdateTask` rethrows (`src/lib/tasks/tasks-api.ts:151`), so the API answers 500, and Next.js writes the uncaught error, message included, to the function log. `updateTaskStatusAction` (`src/app/dashboard/projects/[projectId]/actions.ts:85-106`) has no catch, so `revalidatePath` never runs and the operator sees an error.
4. Result: the board shows the new status after a reload, but Linear and Monday.com keep the old one until another save of that Task. A create leaves no tracker record until the Task's next save. Ticket 30's "catches up on the next save" covers it only if another save comes.

The audit entry schema accepts any output (`z.unknown`), so a Task's values cannot make the append fail every time; it needs a storage failure between the two writes. `docs/architecture.md:28` and `docs/runbooks.md:123` describe what happens when the entry of a Client or Project write fails, and say nothing of Tasks. (The review also cited `docs/runbooks.md:22`; that row is about a tracker that fails, not an audit entry.)

**Options, to decide:**
1. **Take the save back**, as Client and Project writes do through `appendWriteEntry`: delete a created Task, put back the fields of an update, write the `[audit]` line, and answer 503 "Nothing was saved because the audit log could not be written. Try again." Putting back an update must not undo a later change (a tracker's webhook or another save), so it needs a compare-and-set on what the update wrote.
2. **Mirror what was stored.** `task-service` throws a typed error that carries the stored Task, and `withTrackerMirrors` starts `mirrorTask` with it before rethrowing. The API answers 503 "The change was saved, but the audit log could not be written." A save that stuck is then mirrored like any other.
3. **Keep it** and document it (the runbook text below).

**Recommendation:** 2. The save did stick, so the trackers should have it, and it adds no undo path to a write that trackers and webhooks also change.

**How to prove it.**
- In `src/lib/tasks/with-tracker-mirrors.test.ts` (or through `handleCreateTask` and `handleUpdateTask` in `tasks-api.test.ts`): `createTaskService` over the in-memory Task repository, an AgentActionLog repository whose `append` rejects, wrapped in `withTrackerMirrors` with two spy mirrors. Today `update({ status: "done" })` rejects with the append's error, the stored status is `done`, and neither mirror is called; a create rejects with 1 Task stored and no mirror call. With option 2, each mirror is called once with the stored Task and the API answers 503. With option 1, nothing is stored, no mirror is called and the `[audit]` line names the Task.
- The review's probe is `r36-probe-audit.test.ts` in `/tmp/claude-0/s/001571369537/scratchpad/r36/tracker-review-probes/`, and the verifier's is `r36v-t3-probe.test.ts` in `/tmp/claude-0/s/001571369537/scratchpad/r36/verifier/`, while the session's scratch directory lasts.

**Docs (coordinator):** option 1 or 2 changes "When the entry cannot be written" in `docs/architecture.md` and the `[audit]` row in `docs/runbooks.md`. Until then, in `docs/runbooks.md`, Common failures: "**Task saved, but not in Linear or Monday.com, and no sync-log line**: the save's audit entry could not be written. The Task was stored, the save answered with an error, and neither tracker was sent it. Save the Task again; both trackers get it with that save (ticket 37)."
