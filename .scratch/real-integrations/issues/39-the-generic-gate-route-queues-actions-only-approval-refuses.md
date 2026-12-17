# 39 — The generic gate route queues Deposits and emails that only approval refuses

**What to build:** Decide whether `POST /api/policy-gates` should check a live action when it is requested, as the Project's Deposit route and a SOW send already do, so that the approval queue holds no gate that approving can only refuse.

**Blocked by:** none

**Status:** needs-triage (nothing is sent or charged: approval refuses such a gate with 400 before the claim and it stays pending; the owner chooses between the options below)

**Found:** December 15, by the combined review of tickets 30 to 33 and 35 (finding S5), and confirmed by its verifier, who found it reaches emails too.

**The defect.**
1. `resolveRequest` returns the payload unchanged for every action but `sow_send` (`src/lib/policy-gates/effects.ts:256-257`), and `requestPolicyGateInputSchema` accepts any record as the payload (`src/lib/policy-gates/schemas.ts:73-79`). So `POST /api/policy-gates` with `invoice_or_deposit` stores a Deposit with an amount above Stripe's maximum, a fraction of a cent, a currency other than USD, no amount, or a Project that does not exist. Approval refuses each with 400, for example "Deposit amount is more than Stripe can charge ($9,999,999,999.99)", "Deposits are collected in US dollars only" or "The Project no longer exists".
2. The Project's Deposit route checks the amount and the Project when the Deposit is requested (`src/lib/stripe/deposit-service.ts:38-43`), and a SOW send is resolved and checked then (`effects.ts:255-270`). The generic route checks nothing else at request time.
3. The same holds for `client_email`: the route queues a recipient with a display name, or an empty subject (201), which only approval refuses (400). The dashboard form checks it first (`src/app/dashboard/policy-gates/actions.ts:37-43`); the API does not.
4. `docs/integrations.md:40` says a Deposit above $9,999,999,999.99 "is refused when it is requested, and again with 400 when its gate is approved". That holds only on the Deposit route. The operator is left to deny each such gate.

The existing tests rely on it: `src/lib/policy-gates/effects.test.ts:606-644` queue invalid Deposits through `service.request` with `resolveRequest` wired, then assert the 400 at approval.

**Options, to decide:**
1. **Check every live action when it is requested.** In `resolveRequest`, run `readDeposit` and `readEmailPayload` and throw `InvalidPolicyGateRequestError` with their reason, as for `sow_send`. The approval checks stay for gates stored before. The tests above then seed such gates through the repository instead.
2. **Refuse `invoice_or_deposit` on the generic route,** so that Deposits are requested only through `/api/projects/<id>/deposits`, and leave emails as they are.
3. **Keep it,** and change `docs/integrations.md:40` to say "is refused when it is requested through the Project's Deposit route, and again with 400 when its gate is approved".

**Recommendation:** 1. It closes both the Deposit and the email case, and approval keeps its own checks.

**How to prove it.**
- In `src/lib/policy-gates/effects.test.ts`, through `handleRequestPolicyGate`: each of the five Deposit payloads above, a recipient with a display name and an empty subject. Today each answers 201 and approval answers 400. With option 1 each answers 400 with the reason, and no gate is stored. With option 2 every `invoice_or_deposit` request on the generic route answers 400.
- A gate stored before the change, seeded through the repository, is still refused with 400 at approval.
- The review's probe is `r36-probe-generic-request.test.ts` in `/tmp/claude-0/s/001571369537/scratchpad/r36/stripe-probes/`, and the verifier's is `r36v-generic-email.test.ts` in `/tmp/claude-0/s/001571369537/scratchpad/r36/stripe-verifier/`, while the session's scratch directory lasts.

**Docs (coordinator):** `docs/integrations.md:40` (Stripe) in any case, and the "Approval refused with 400" entry in `docs/runbooks.md` for option 1 or 2.
