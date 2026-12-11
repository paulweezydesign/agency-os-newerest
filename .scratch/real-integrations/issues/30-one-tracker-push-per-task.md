# 30 — One tracker push in flight per Task and tracker

**What to build:** Order the outbound pushes for one Task. Found by Copilot on pull request 39 (thread 4879846448) and confirmed by an independent verifier with a probe; deferred from that pull request because the fix is a concurrency design change. **Do this before Linear or Monday.com is switched on for real use.**

**Blocked by:** 28

**Status:** ready-for-agent

**The defect.** Since Task saves stopped waiting on the trackers (package 22), two saves of one Task within the time a push takes can reach the tracker out of order. For an already linked Task, `syncTaskToLinear` and `syncTaskToMonday` go straight to `updateIssue` / `updateItem` with no claim; only creates are serialized by `claimTrackerLink`. The Linear adapter does up to three retried reads before its one mutation, so an older push can hold its copy for seconds while a newer one completes. The older push then overwrites the newer value in the tracker, the tracker reports it as a normal change, and the inbound webhook sets the Task back to the older value. Each push sends the whole mapped Task, so an older push also undoes a newer save of a different field. `mirrorTask`'s reread only covers a save stored before the mirror starts.

**Two cheaper options do not work:** an in-process queue does not hold across function instances; rereading after the write and pushing again when the stored Task differs can oscillate with the tracker's own echo, because inbound events also write the Task.

**Design.** One push in flight per Task and tracker, with a pending marker.
1. Repository (`src/lib/tasks/task-repository.ts`, `mongoose-task-repository.ts`, `task-model.ts`, `testing/task-repository-contract.ts`): reuse the per-tracker claim slot (`linearLinkClaim` / `mondayLinkClaim`) for updates and add a `pending` flag to it. `markTrackerPushPending` sets it atomically only while a live claim exists; finishing the claim returns the stored Task and whether `pending` was set, and clears the claim.
2. Push functions (`src/lib/linear/push-task-to-linear.ts`, `src/lib/monday-sync/push-task-to-monday.ts`, the linked path): claim first. If the claim is held, mark it pending and return `superseded` (retry the claim once if it was released meanwhile). If claimed, map the Task as stored at claim time and push. On any failure release the claim, then log as today. On not-found hand the held token to the create path. On success finish the claim; if it was pending, sync again from the stored Task. Only AgencyOS saves set the flag, so an inbound echo cannot trigger a re-push.
3. Decide and document the new failure mode: a claim left by a stopped function skips that Task's pushes until it expires (5 minutes today), where today the very next save pushes.

**Tests:** the repository contract for both repositories (pending only under a live claim; finish returns it and clears the claim; an expired claim can be taken over); both push suites with a gated first update (the second save returns `superseded` and makes no tracker call; the tracker then receives save 1 then save 2 and ends on save 2's values; the assignee variant; a failed update releases the claim; a deleted issue or item is recreated exactly once); `with-tracker-mirrors.test.ts` with the probe's scenario inside a request. The verifier's probe is described in the pull request 39 thread.

**Docs:** remove the known gap from `docs/webhook-safety.md` and `docs/integrations.md` once this lands.
