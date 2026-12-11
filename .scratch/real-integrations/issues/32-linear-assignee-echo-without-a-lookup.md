# 32 — Recognise a Linear assignee echo without asking Linear

**What to build:** Take the Linear users lookup off the webhook's response path for the echo of AgencyOS's own push. Found by Copilot on pull request 39 (thread 4879846603) and confirmed by an independent verifier with a probe.

**Blocked by:** 30 (same push function)

**Status:** ready-for-agent

**Owns:** `src/lib/tasks/schemas.ts`, the Task repository port, both Task repositories, the Task model, `testing/task-repository-contract.ts` and their tests; `src/lib/linear/linear-client.ts`, `linear-http-client.ts`, `push-task-to-linear.ts`, `apply-linear-webhook.ts` and their tests; `src/lib/linear/linear-webhook-api.test.ts`; any test double or fixture that implements the Linear client port. Not the Monday.com files, not the webhook handlers, not `docs/`, `CONTEXT.md` or `.scratch/`.

**The defect.** When a Linear event names an assignee whose name or email differs from the Task's, `dropAssigneeEcho` (`src/lib/linear/apply-linear-webhook.ts`) asks Linear's users query before the route answers. That query is sent up to three times with a 10-second deadline each, so the route can take 30 to 40 seconds; Linear waits 5. A slow lookup that succeeds is applied, but Linear counts a failed delivery and resends (the resend answers `duplicate`). A lookup that fails answers 503 by design. Repeated failed deliveries can lead Linear to disable the webhook. A shorter deadline is not the fix: a 503 inside 5 seconds is the same failed delivery to Linear, and it would defer changes that are applied today onto resends that may be refused as stale.

**Design.** Remember on the Task which Linear user its assignee matched the last time AgencyOS pushed it, and use that instead of asking.

1. **What is stored.** The Task carries an optional `linearAssignee: { name, userId }`. `name` is the Task's assignee exactly as it was pushed. `userId` is the one Linear user that name matched, or null when it matched none or several. It is trusted only while `name` equals the Task's current assignee. So nothing else that changes the assignee (an AgencyOS save, a Linear event, a Monday.com event) has to keep it in step: after any such change it is out of date and ignored until the next push replaces it.
   - *Why the name is stored with the id.* An id on its own goes stale and then gives a wrong answer. Example: the Task is pushed with assignee "bobby", which matches Bob. The assignee is changed to "carol" in AgencyOS and that push fails. Someone then assigns the issue to Bob in Linear. With only Bob's id stored, that real change would be dropped as an echo. With the name stored, "bobby" is not the Task's assignee any more, the stored value is ignored, and the lookup runs as it does today.
   - Absent means not known: a Task pushed before this change, or never pushed. Existing stored Tasks and existing Task fixtures stay valid without it.
2. **Linear port and adapter.** `createIssue` and `updateIssue` also answer the user id the requested assignee matched: the id, or null for no single match, or nothing when no assignee was requested. The adapter already resolves this before its mutation (`assigneeInput`), so this adds no request.
3. **Outbound** (`syncTaskToLinear`). After a create or update that Linear carried out, save `{ name: <the assignee that was pushed>, userId }` on the Task, or clear it when the Task has no assignee. This is a cache write: if it fails, the push is still a success, nothing more is logged, and the next push writes it again. It is not written when the tracker call failed.
4. **Inbound** (`dropAssigneeEcho`). When the stored `name` equals the Task's assignee: the event is an echo exactly when the stored `userId` equals the event's `assignee.id`, and Linear is not asked either way (a stored null means the Task's assignee matches no Linear user, so the event is a real change). Otherwise look the user up as today, with today's error handling.
5. Do not shorten the lookup's deadline until the live check on Linear's resend timestamps is settled.

**What this does not cover.** The stored value is written just after Linear answers the mutation, and Linear's event for that mutation is sent at about the same time. An event that arrives before the write finds the previous value, whose name no longer matches, and falls back to the lookup. That is the behaviour before this change, for that one delivery. Events about Tasks whose assignee was last changed by a tracker also use the lookup until the next AgencyOS push.

**Tests.**
- Adapter: create and update answer the matched user id, null when no single user matches, and nothing when the assignee is cleared; no request is added (the scripted fetch sees the same requests as before).
- Push: the value is saved after a create and after an update, with the assignee as pushed; it is cleared when the Task has no assignee; it is not saved when the tracker call fails; a failing save of it leaves the push `synced` and adds no sync log entry.
- Inbound: an echo whose assignee id equals the stored id leaves the Task unchanged and never calls `findUserId`; a different id is applied without a call; a stored null is applied without a call; a stored value for another name (the stale case in the example above) calls `findUserId` and applies the change; no stored value behaves exactly as before; with a `findUserId` that never settles, a delivery for a Task with a current stored value still answers.
- Repositories (contract, both): the value round-trips, is absent by default, can be replaced and cleared, and is scoped to the Tenant.

**Docs (coordinator, after review):** `docs/webhook-safety.md` (Linear bullet) and `docs/integrations.md`.
