# 32 — Recognise a Linear assignee echo without asking Linear

**What to build:** Take the Linear users lookup off the webhook's response path. Found by Copilot on pull request 39 (thread 4879846603) and confirmed by an independent verifier with a probe; deferred because it adds a stored field across the Task schema, model, both repositories and the Linear client port.

**Blocked by:** 30 (same push function)

**Status:** ready-for-agent

**The defect.** When a Linear event names an assignee whose name or email differs from the Task's, `dropAssigneeEcho` (`src/lib/linear/apply-linear-webhook.ts`) asks Linear's users query before the route answers. That query is sent up to three times with a 10-second deadline each, so the route can take 30 to 40 seconds; Linear waits 5. A slow lookup that succeeds is applied, but Linear counts a failed delivery and resends (the resend answers `duplicate`). A lookup that fails answers 503 by design. Repeated failed deliveries can lead Linear to disable the webhook. A shorter deadline is not the fix: a 503 inside 5 seconds is the same failed delivery to Linear, and it would defer changes that are applied today onto resends that may be refused as stale.

**Design.** Store the assignee's Linear user id on the Task (`linearAssigneeId`, nullable): have `createIssue` and `updateIssue` return it and `syncTaskToLinear` save it. In `dropAssigneeEcho`, an event whose `assignee.id` equals the stored id is an echo, with no API call. Fall back to the lookup only when the stored id is null (Tasks linked before this change). Do not shorten the lookup's deadline until the live check on Linear's resend timestamps is settled.

**Tests:** an echo whose assignee id equals the stored id leaves the Task unchanged and never calls `findUserId`; with a `findUserId` that never settles, a delivery for a Task with a stored id still answers 200; the resolved id is saved on create and update and cleared when the assignee is cleared or matches no Linear user.

**Docs:** `docs/webhook-safety.md` (Linear bullet) and `docs/integrations.md`.
