# 14 — Stripe webhook and Deposit records

**What to build:** The Stripe webhook route verifies, de-duplicates and credits a paid Deposit exactly once. It meets the bar in `docs/webhook-safety.md`.

**Blocked by:** 13 — Policy gate effects, 15 — Linear mirroring and webhook (builds the event ledger)

**Status:** done (pull request #38, merged December 10)

**Owns:** `src/app/api/webhooks/stripe/`, `src/lib/stripe/webhook-api.ts`, `webhook-api.test.ts`, the Stripe cases in `src/app/api/webhooks/webhook-routes.test.ts`, the deposit methods in `src/lib/projects/` and their tests, and `applyCheckoutCompleted` in `src/lib/stripe/deposit-service.ts`.

- 503 when `STRIPE_WEBHOOK_SECRET` is not set, before reading the body. A missing or bad signature is refused before anything is parsed or stored.
- Use the webhook event ledger in `src/lib/webhooks/` (built by package 15). A finished event that arrives again is acknowledged and changes nothing.
- A paid Checkout Session is matched to the Deposit request AgencyOS stored when it created the session. Tenant, Project and amount come from that record, not from the event. An unknown session or a mismatched amount credits nothing.
- Crediting the Project is one atomic update that is idempotent on the session id. Read-then-write of `depositTotal` goes away.
- Event types AgencyOS does not act on are acknowledged with 200 so Stripe stops retrying them.
- Stripe's fulfillment guide (https://docs.stripe.com/checkout/fulfillment) sets the rules: credit on `checkout.session.completed` only when `payment_status` is not `unpaid`, and on `checkout.session.async_payment_succeeded` for delayed payment methods. The same payment can arrive as two different events, more than once, concurrently and in any order (https://docs.stripe.com/webhooks), so crediting must be idempotent on the Checkout Session id, not only on the event id.
- The `Stripe-Signature` header can carry several `v1` entries and unknown entries; accept any matching `v1` and ignore the rest.
- From the approval effects package (done): match the event with `getBySessionId(session.id)` on the Deposit request repository (`src/lib/stripe/deposit-request-repository.ts`, Mongoose implementation beside it), take Tenant, Project and amount from that record, and credit through `markPaid(sessionId)`, an atomic open-to-paid compare-and-set. Credit the Project only when `markPaid` actually moved the record, in a way that stays correct if the process dies between the two writes and the event is applied again (the ledger re-applies a started event after its claim lapses).
- From the Linear mirroring package (done): read the raw body with `readRequestBody` (`src/lib/webhooks/read-request-body.ts`); follow `src/app/api/webhooks/linear/route.ts` for the order of checks. Stripe signs the whole payload, so the event id is a signed ledger key. Move the Stripe cases out of `src/app/api/webhooks/webhook-routes.test.ts` into the Stripe route's own test, editing the shared file only with small exact edits: the Monday.com package may be editing its own cases at the same time. When both are moved out, delete the shared file if it is empty.
- From the Stripe adapter review: `constructStripeWebhookEvent` (`src/lib/stripe/stripe-signature.ts`) throws `StripeWebhookError` with `reason` `signature` (answer 401), `unsupported_event` (answer 200, nothing changes) or `malformed_event` (answer 400). Pass it the unmodified body from `request.text()` and the `Stripe-Signature` header. Stripe sends `amount_total` in cents and AgencyOS stores dollars, which is another reason to credit the amount recorded on the Deposit request. A `checkout.session.completed` with `payment_status: "unpaid"` credits nothing; the later `checkout.session.async_payment_succeeded` for the same session credits it once.

- [ ] The same paid event delivered three times credits the Project once
- [ ] Two deliveries racing each other credit the Project once
- [ ] An event for a session AgencyOS did not create changes nothing
- [ ] Invalid events never initialise storage
- [ ] Own tests, `npx tsc --noEmit` and `npx eslint` on the owned files pass
