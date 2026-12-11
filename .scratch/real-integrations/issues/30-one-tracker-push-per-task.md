# 30 — One tracker push in flight per Task and tracker

**What to build:** Order the outbound pushes for one Task. Found by Copilot on pull request 39 (thread 4879846448) and confirmed by an independent verifier with a probe. **Do this before Linear or Monday.com is switched on for real use.**

**Blocked by:** 28

**Status:** done (as built below)

**Owns:** `src/lib/tasks/` (the repository port, the in-memory and Mongoose repositories, the model, `testing/task-repository-contract.ts`, `mirror-task.ts`, `with-tracker-mirrors.ts`, and their tests), `src/lib/linear/push-task-to-linear.ts` and `src/lib/monday-sync/push-task-to-monday.ts` with their tests, `src/lib/monday-sync/task-service-mirrors.test.ts`, and any other test that calls the claim methods or the two push functions. Not the adapters (`*-http-client.ts`), not the inbound apply functions or webhook handlers, not `docs/`, `CONTEXT.md` or `.scratch/`.

**The defect.** Since Task saves stopped waiting on the trackers (package 22), two saves of one Task within the time a push takes can reach the tracker out of order. For an already linked Task, `syncTaskToLinear` and `syncTaskToMonday` go straight to `updateIssue` / `updateItem` with no claim; only creates are serialized by `claimTrackerLink`. The Linear adapter does up to three retried reads before its one mutation, so an older push can hold its copy for seconds while a newer one completes. The older push then overwrites the newer value in the tracker, the tracker reports it as a normal change, and the inbound webhook sets the Task back to the older value. Each push sends the whole mapped Task, so an older push also undoes a newer save of a different field. `mirrorTask`'s reread only covers a save stored before the mirror starts. The inbound routes have the same shape: two quick events from one tracker start overlapping pushes to the other.

**Two cheaper options do not work.**
- An in-process queue does not hold across function instances.
- Pushing again whenever the stored Task differs from what was sent, with nothing else to go on, can loop with the tracker's own events. The event for an older push arrives while the next push is in flight and sets the Task back (the inbound path cannot tell it from a change made in the tracker), so that push finds the Task different from what it sent and pushes again, and so on.

**Design.** Every push to a tracker, update or create, holds the Task's claim for that tracker (`linearLinkClaim` / `mondayLinkClaim`). A push that finds the claim held leaves a mark on it and gives way. The holder pushes again when it finishes and finds the mark.

1. **Repository** (port, in-memory, Mongoose, model, contract):
   - Taking the claim no longer depends on an `expected` link. It succeeds when the Task has no live claim and answers the Task as stored at that moment. The holder decides between update and create from that Task, never from the copy it was called with. (Only the push functions write the link fields, and only under the claim.)
   - A claim can carry a pending mark. Marking succeeds only while a live claim exists, in one atomic write, and answers when that claim was taken; it answers null when there is no live claim. Taking a claim, first or over an expired one, starts without the mark.
   - Finishing a push drops the claim while its token still holds, in one atomic write, and answers the Task as stored then and whether the mark was set. It answers null when the token no longer holds. This replaces releasing a claim.
   - Linking (`completeTrackerLink`) stays as it is: it saves the link, drops the claim and answers the Task as stored then.
   - Every operation is scoped to the Tenant, and a malformed id answers null.
2. **Push functions** (`syncTaskToLinear`, `syncTaskToMonday`), the same shape in both:
   - Get the client as today (not connected: `skipped`, nothing claimed).
   - Take the claim. If it is held, mark it and answer `superseded` with no tracker call. If marking finds no live claim (the holder finished in between), take the claim again; give up after a few rounds with one `error` entry.
   - As the holder, map the Task the claim returned. Linked: update. Not linked, or the update says the record is gone: create under the same claim, as today (`completeTrackerLink`, then push again if the Task it returns maps differently from what was sent).
   - Update succeeded: write the entry as today, then finish. If the mark was set and the Task finish returned maps differently from what was sent, push again from that Task.
   - Update failed (anything but "gone"): finish, write the `error` entry as today, and if the mark was set push again from the Task finish returned. A save that gave way must still get its attempt, whatever happened to the push it gave way to.
   - Create refused (`not_performed`): finish instead of release, write the entry as today, and push again if the mark was set. Create with an unknown outcome keeps the claim, as today.
   - Finish answered null (the claim expired and another push took it): that push sends the stored Task, so do not push again.
   - A push only ever goes again because another push left a mark, and each round takes a fresh claim, so it ends when saves stop arriving. A change the same tracker's webhook wrote to the Task never causes a push to that tracker.
3. **The new failure mode, decided.** A push cut off mid-flight (the function stopped) leaves its claim until it expires, `TRACKER_LINK_CLAIM_TTL_MS`, 5 minutes. Saves in that time give way to it and are not mirrored; the first save after it expires mirrors the Task as stored. Before this change the very next save pushed. So that this is visible, a push that gives way to a claim taken more than one minute earlier (longer than any push runs: about 50 seconds at worst) writes one `error` sync log entry saying the change is waiting on a push that may have stopped, and that the first save after the claim's expiry time sends it. One lifetime for both kinds of claim is kept on purpose: a shorter one for updates needs an expiry time stored in the claim and a way to extend it for a create whose outcome is unknown. Revisit if the live checks show functions being cut off.

**Tests.**
- The repository contract, run against both repositories (in-memory always, Mongoose through the opt-in MongoDB test): the claim answers the stored Task and needs no expected link; a second claim is refused while the first is live; marking only works under a live claim and answers when it was taken; finish answers the stored Task and the mark and frees the claim; finish with another token answers null and leaves the claim; an expired claim can be taken over, starts unmarked, and the old holder's finish and link both answer null; Tenant scoping and malformed ids.
- Both push suites, with a gated first update: the second save answers `superseded` and makes no tracker call; the tracker then receives save 1 and then save 2 and ends on save 2's values; the same for an assignee; the second push takes its values from the stored Task even when called with an older copy; a failed first update still sends save 2 and logs the failure; a second save that changes nothing mapped causes no extra call; a deleted issue or item is recreated exactly once while a second save waits; a refused create with a save waiting tries again; an unknown create outcome keeps the claim; a give-way to a claim older than a minute writes the entry, and a give-way to a young one writes nothing; a Task written by the tracker's own event during a push is not pushed back.
- `with-tracker-mirrors.test.ts`: the verifier's scenario inside a request (two saves, the first push stalled) ends with the tracker and the Task on save 2. The probe is at `/tmp/claude-0/s/001571369537/scratchpad/copilot-r3/4879846448/src/probe.test.ts` while the session's scratch directory lasts.
- `cross-tracker-mirroring.test.ts`: two quick events from one tracker reach the other in order.

**Docs (coordinator, after review):** remove the "pushes are not ordered" known gap from `docs/webhook-safety.md` and `docs/integrations.md`, add the failure mode above, and add the one-minute entry to `docs/runbooks.md`.

**As built (implement, review and stress check, December 11).** Where the build departs from the design above, and why:
- The repository methods are `claimTrackerPush` (no `expected` link), `markTrackerPushPending` and `finishTrackerPush`, which replaces `releaseTrackerLink`. `completeTrackerLink` is unchanged. Claims stored as `{ token, at }` stay readable, and claim, mark and finish leave the Task's `updatedAt` alone.
- A push that finds the claim held tries at most twice (claim, mark, claim again) and writes no error when the second claim is refused: the push that took the claim read the Task after this save, so it carries it.
- A marked holder pushes again whenever it finishes, also when the Task matches what it sent: the tracker may have changed in between (found by the stress check, which proved the divergence). The cost is one extra update in that case.
- The holder finishes, then starts its next push, then writes its sync log entry, so a slow entry (a Slack post) does not widen the window for the tracker's report of the push.
- The waiting entry is written for a give-way to a claim more than 3 minutes old (`TRACKER_PUSH_STALLED_AFTER_MS`), not 1: a live push to Linear can take about 130 seconds when Linear is failing or rate-limiting, and these entries are posted to Slack.
- The "could not save its link" entry now says the second record is created on the first save more than 5 minutes later, not on the next save.
- A seeded interleaving test (`src/lib/tasks/tracker-push-interleavings.test.ts`) checks the guarantees over 1,000 random interleavings; set `TRACKER_PUSH_SEED` to replay one.

**Left open:** the tracker's report of a push can still overwrite a save made during that push in a narrow window (ticket 35); a storage reply lost twice in a row, or delayed past the claim lifetime, can leave a waiting save unsent until the next save (both need retryable writes to fail).
