# 38 — A gate request whose log entry cannot be written answers an error for a stored gate

**What to build:** Decide what requesting a policy gate does when its `policyGates.request` entry cannot be written. Today the gate is stored and the request answers 500, so a retry of a Deposit request stores a second pending gate for the same Deposit.

**Blocked by:** none

**Status:** needs-triage (rare: it needs a storage failure between the gate and its entry; nothing is sent or charged unless the operator approves both gates; the owner chooses between the options below)

**Found:** December 15, by the combined review of tickets 30 to 33 and 35 (finding S6), and confirmed by its verifier in memory and on MongoDB. It predates ticket 33 (the append dates from e3d43f4).

**The defect.**
1. `request` stores the gate (`src/lib/policy-gates/policy-gate-service.ts:365-374`) and then awaits `actionLogs.append` with no guard (`:382-395`). If the append fails, the request rejects although the pending gate is stored.
2. `handleStartDeposit` rethrows an error it does not know (`src/lib/stripe/deposits-api.ts:63-71`), and the route has no catch (`src/app/api/projects/[projectId]/deposits/route.ts`), so Next.js answers 500 and writes the error, message included, to the function log. `handleRequestPolicyGate` does the same for `POST /api/policy-gates` (`src/lib/policy-gates/policy-gates-api.ts:126-140`).
3. The Deposit route passes no `requestKey` (`src/lib/stripe/deposit-service.ts:45-57`), so a retry stores a second pending gate for the same Deposit. If the operator approves both, the Client is offered two open Checkout links for one Deposit, and both are credited if paid. The verifier's MongoDB run through `handleStartDeposit` with the Mongoose repositories left 2 pending gates for the Project, both with `requestKey` null.
4. `deny` has the same unguarded append (`policy-gate-service.ts:491-500`). A retry there answers 409, so it duplicates nothing, but the operator is shown an error for a denial that was recorded.

Clients and Projects take the write back when their audit entry fails (`docs/architecture.md:28`, the `[audit]` row of `docs/runbooks.md`); gates neither take it back nor guard it. The approval's own entries are guarded since the combined review (`afterRecorded`, for success and failure alike).

**Options, to decide:**
1. **Guard the entry** as `afterRecorded` does: log `[policy-gates] gate <id> is recorded, but the policyGates.request entry failed: <class>` and answer 201 with the stored gate. Smallest. The gate then has no request entry in the audit log, as an approval whose entry failed has none.
2. **Take the gate back** when its entry cannot be written (the Client and Project rule): delete the pending gate and answer 503 "Nothing was saved because the audit log could not be written. Try again." Needs a repository delete that removes the gate only while it is still pending, and an `[audit]`-style line when the delete fails too.
3. **Make a retry find the same gate:** the Deposit route takes an idempotency key from its caller (one per submit) and passes it as `requestKey`, so a retry returns the stored gate. It does not stop the 500, and a caller that sends no key is not helped.

For `deny`, option 1's guard in any case.

**Recommendation:** 1, with 3 later if a form starts calling the Deposit route.

**How to prove it.**
- In `src/lib/stripe/deposit-service.test.ts` (or `policy-gate-service.test.ts`): make the first `actionLogs.append` reject, request a Deposit through `handleStartDeposit`, then request it again. Today the first call throws, the retry answers 201 and the Project has 2 pending Deposit gates. With option 1: 201, one gate, and one `[policy-gates]` line holding the class and never the message. With option 2: 503 and no gate. With option 3: the retry answers the first gate's id.
- For `deny`: the append rejects once; with the guard, `deny` answers the denied gate.
- The review's probe is `r36-probe-request-log.test.ts` in `/tmp/claude-0/s/001571369537/scratchpad/r36/stripe-probes/`, and the verifier's MongoDB run is `r36v-stripe-mongo.test.ts` in `/tmp/claude-0/s/001571369537/scratchpad/r36/stripe-verifier/`, while the session's scratch directory lasts.

**Docs (coordinator):** the `[policy-gates]` row of `docs/runbooks.md`'s log table for option 1, and "When the entry cannot be written" in `docs/architecture.md` for option 2.
