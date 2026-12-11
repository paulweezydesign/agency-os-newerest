# 33 — Expire a Checkout Session AgencyOS could not record

**What to build:** Make the recovery automatic when the Deposit request cannot be stored after Stripe created the session. Found by Copilot on pull request 39 (thread 4879846326) and confirmed by an independent verifier with a probe; deferred because every fix is a design change on the money path. **Do this before Stripe is switched on in live mode.**

**Blocked by:** none

**Status:** needs-triage

**The defect.** `DepositRequestRepository.ready()` checks only that the store's indexes exist. Approval then claims the gate (a write to the same database), creates the Checkout Session, and stores the Deposit request. If that last insert fails (a failure specific to the Deposit request collection, or in the milliseconds after the claim), the session exists and no runtime path can credit a payment through it. It is contained today: the gate is recorded `unknown` with the session id, approval answers 503, the approval queue withholds the link and tells the operator to expire the session, the portal and Project page list only stored requests, the session lapses after 24 hours, and `docs/runbooks.md` has the manual step.

**Options, to decide:**
1. **Expire it automatically (smallest).** Add `expireCheckoutSession` to the Stripe port (`POST /v1/checkout/sessions/<id>/expire`, idempotency key `policy-gate/<gateId>/expire`), call it best-effort in the catch around `depositRequests.create` in `src/lib/policy-gates/effects.ts`, keep the gate `unknown` with the reference plus a marker that the session was expired, and say so in the queue. If the expire call fails, keep today's behaviour and text. A new Stripe write that has never run live.
2. **Reserve first.** Store the Deposit request in a new `reserved` state before calling Stripe and attach the session afterwards. Needs a new status, a partial unique index rebuilt on an existing collection, display filters, and a webhook fallback by metadata `gateId` for the attach that can still fail.
3. **Credit by metadata.** Let the webhook create the missing Deposit request from the gate named in the session's metadata when the gate is approved and `unknown`. Changes the rule that only a stored request is credited.

**Tests (option 1):** the insert rejects, so the next request is the expire call with the expected key and the gate is `unknown` with the reference and the marker; the insert rejects and expire answers 500, so the gate and text are exactly as today; the adapter's request shape and its mapping of "already expired"; both queue texts.

**Docs:** `docs/integrations.md` (Stripe), `docs/runbooks.md`, `docs/webhook-safety.md`.
