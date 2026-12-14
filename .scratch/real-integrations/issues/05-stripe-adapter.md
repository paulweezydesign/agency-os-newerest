# 05 — Stripe adapter

**What to build:** A real Stripe client behind `StripeClient`: create a Checkout Session for a Deposit, and verify webhook signatures (ADR-0005).

**Blocked by:** foundation (done)

**Status:** done (pull request #38, merged December 10)

**Owns:** `src/lib/stripe/stripe-client.ts`, `stripe-http-client.ts`, `stripe-http-client.test.ts`, `stripe-signature.ts`, `stripe-signature.test.ts`, `stripe-client.fake.ts`, `get-stripe-client.ts`, and the fake's import lines in `src/lib/stripe/webhook-api.test.ts`, `src/lib/stripe/deposit-service.test.ts` and `src/app/api/webhooks/webhook-routes.test.ts`. Do not change `deposit-service.ts`, `webhook-api.ts` or any route; later packages own them.

- `createCheckoutSession({ tenantId, projectId, amount, currency?, gateId?, idempotencyKey? })`: a one-off payment session, form-encoded as Stripe documents. `amount` is in dollars; send integer cents and return dollars. Only `usd` is supported; refuse any other currency before a request.
- Put `tenantId`, `projectId` and `gateId` in the session metadata. Success and cancel URLs come from `AGENCYOS_APP_URL`, which must be an absolute http(s) URL.
- `idempotencyKey` goes in Stripe's idempotency header; only then is the write `retry: "safe"`.
- `verifyStripeSignature({ payload, header, secret, toleranceSeconds?, now? })` in `stripe-signature.ts`: Stripe's documented scheme over the raw payload, constant-time comparison, timestamp tolerance, multiple signatures in one header.
- `constructWebhookEvent` uses `STRIPE_WEBHOOK_SECRET` from the `stripeWebhook` integration, which may be set independently of the API key. Without it, it throws the not-connected error for `stripeWebhook`.
- `verifyStripeConnection` reads the account and says whether the key is a test-mode or live-mode key.

- [ ] The request matches the official documentation: URL, method, auth header, body encoding and fields
- [ ] A 2xx maps to the port's return type; a malformed success body is an error, not a guess
- [ ] A refusal (4xx) is a `StripeClientError` with `outcome: "not_performed"` and the provider's own explanation; a 5xx or lost write is `unknown`
- [ ] No credential appears in any error message (assert it in a test)
- [ ] The factory returns the HTTP adapter when configured and a disconnected client otherwise
- [ ] The in-memory client lives in `stripe-client.fake.ts` with unchanged behaviour and no non-test file imports it
- [ ] `verifyStripeConnection` makes one read-only identity call
- [ ] Own tests, `npx tsc --noEmit` and `npx eslint` on the owned files pass

- [ ] Signature tests cover: valid, wrong secret, altered payload, stale timestamp, missing or malformed header
