# 33 — Expire a Checkout Session AgencyOS could not record

**What to build:** Make the recovery automatic when the Deposit request cannot be stored after Stripe created the session. Found by Copilot on pull request 39 (thread 4879846326) and confirmed by an independent verifier with a probe; deferred because every fix is a design change on the money path. **Do this before Stripe is switched on in live mode.**

**Blocked by:** none

**Status:** ready-for-agent (option 1 chosen, December 11)

**The defect.** `DepositRequestRepository.ready()` checks only that the store's indexes exist. Approval then claims the gate (a write to the same database), creates the Checkout Session, and stores the Deposit request. If that last insert fails (a failure specific to the Deposit request collection, or in the milliseconds after the claim), the session exists and no runtime path can credit a payment through it. It is contained today: the gate is recorded `unknown` with the session id, approval answers 503, the approval queue withholds the link and tells the operator to expire the session, the portal and Project page list only stored requests, the session lapses after 24 hours, and `docs/runbooks.md` has the manual step.

**Options, to decide:**
1. **Expire it automatically (smallest).** Add `expireCheckoutSession` to the Stripe port (`POST /v1/checkout/sessions/<id>/expire`, idempotency key `policy-gate/<gateId>/expire`), call it best-effort in the catch around `depositRequests.create` in `src/lib/policy-gates/effects.ts`, keep the gate `unknown` with the reference plus a marker that the session was expired, and say so in the queue. If the expire call fails, keep today's behaviour and text. A new Stripe write that has never run live.
2. **Reserve first.** Store the Deposit request in a new `reserved` state before calling Stripe and attach the session afterwards. Needs a new status, a partial unique index rebuilt on an existing collection, display filters, and a webhook fallback by metadata `gateId` for the attach that can still fail.
3. **Credit by metadata.** Let the webhook create the missing Deposit request from the gate named in the session's metadata when the gate is approved and `unknown`. Changes the rule that only a stored request is credited.

**Tests (option 1):** the insert rejects, so the next request is the expire call with the expected key and the gate is `unknown` with the reference and the marker; the insert rejects and expire answers 500, so the gate and text are exactly as today; the adapter's request shape and its mapping of "already expired"; both queue texts.

**Docs:** `docs/integrations.md` (Stripe), `docs/runbooks.md`, `docs/webhook-safety.md`.

**Decided: option 1, expire it automatically.**

**Owns:** `src/lib/stripe/` (the port, the HTTP adapter, test doubles and their tests), `src/lib/policy-gates/` (`effects.ts`, `policy-gate-service.ts`, their schemas and tests) and `src/app/dashboard/policy-gates/` (`gate-display.ts` and its test). Not the tracker code, not `docs/`, `CONTEXT.md` or `.scratch/`.

**Design.**
1. **Port and adapter:** `expireCheckoutSession({ sessionId, idempotencyKey })`, sending `POST /v1/checkout/sessions/<id>/expire` with the idempotency key `policy-gate/<gateId>/expire` (https://docs.stripe.com/api/checkout/sessions/expire). Read the documentation for what Stripe answers for a session that is no longer open, and map it: already expired counts as expired; already complete (paid) is a different outcome and must never be reported as expired. Validate the session id before building the URL. Same failure rules as the other writes (refused is `not_performed`, no answer or 5xx is `unknown`), credentials never in an error.
2. **Approval:** in the catch around `depositRequests.create` in `effects.ts`, call it once, best-effort, before throwing `PolicyGateEffectUnrecordedError`. Carry the outcome on that error: `expired`, `complete`, or not known (the call failed). The gate is recorded `unknown` with the session reference, as today, plus that outcome.
3. **Approval queue** (`gate-display.ts`): expired says AgencyOS expired the Checkout Session it could not record, so nothing can be paid through it, and the Deposit can be requested again. Complete says Stripe reports the session as paid although AgencyOS holds no Deposit request for it, so check the payment in the Stripe Dashboard before anything else. Not known keeps today's text (expire the session by hand) exactly.
4. Nothing else changes: the approval's status code, what is stored for a recorded session, and every other path.

**Tests (in addition to those above):** the adapter's exact request (method, path, idempotency key header, no body fields it does not need) and each documented answer, scripted fetch only; approval with the insert rejecting: the expire request follows with the key, and the gate is `unknown` with the reference and `expired`; the expire answering 500 or no answer: gate and text exactly as today; a complete session: the distinct outcome and text; the three queue texts; the idempotency key format; no credential in any error.

**Docs (coordinator):** `docs/integrations.md` (Stripe), `docs/runbooks.md` (the unknown-gate entry) and the known gap in `docs/webhook-safety.md`.
