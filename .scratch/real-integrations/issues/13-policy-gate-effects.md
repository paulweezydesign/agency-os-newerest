# 13 — Policy gate effects

**What to build:** Approving a policy gate performs the real action or refuses clearly. Today approval runs in-memory effects and reports `execution: succeeded`.

**Blocked by:** 01 — Resend adapter, 02 — Slack adapter and notifier, 05 — Stripe adapter

**Status:** done (pull request #38, merged December 10)

**Owns:** `src/lib/policy-gates/` (all files), `src/lib/stripe/deposit-service.ts`, `deposit-service.test.ts`, new `src/lib/stripe/deposit-request-*.ts`, `src/lib/project-artifacts/send-sow.ts`, `src/lib/demo/` and every test that imports the demo effect runner.

- The effect runner receives `gateId` and `correlationId` and may return `{ provider, id, url? }`. The gate stores it as `effectReference`.
- Before claiming a gate the service awaits a `prepare` step: the saved action is valid and its provider is connected. A provider that is not connected raises `PolicyGateNotConnectedError`; the API answers 409 with a message naming the service and the missing variables, and the gate stays pending and undecided. Dry-run gates never touch a provider.
- `client_email`: send through Resend with idempotency key `policy-gate/<gateId>`.
- `sow_send`: load the SOW artifact, its Project and the Client's contact email, and send the SOW through Resend with the same kind of key. A missing artifact or contact email is an invalid action (400), found before the claim.
- `invoice_or_deposit`: create the Checkout Session with the same kind of key and store a Deposit request (Tenant, Project, gate, session id, link, amount, currency, status `open`).
- After the claim: a failure with `outcome: "not_performed"` is recorded as `failed` with the provider's explanation, and the API says nothing left AgencyOS and the action can be requested again. Anything else is `unknown` and needs reconciliation, as today.
- The Slack notice uses `getSlackNotifier`.
- The demo effect runner becomes a test double in `effects.fake.ts`.
- Notes from the adapter reviews:
  - The Resend adapter refuses recipients the old fake accepted (a display name such as `Lead <lead@client.test>`, several addresses, control characters). The pre-claim check must apply the same rule, ideally by reusing the adapter's own check, so such a gate is refused with 400 before it is claimed instead of failing after.
  - `sendEmail` takes `idempotencyKey`; Stripe's `createCheckoutSession` does too. Pass `policy-gate/<gateId>` to both.
  - `integrationRequest` now reports a retried write as `unknown` once any attempt may have gone out, so trust the error's `outcome`.
  - The Stripe adapter refuses any currency but USD before sending, and `readDepositEffectPayload` passes on whatever `payload.currency` holds. Refuse a non-USD deposit when the gate is requested, and again in the pre-claim check for gates already saved.
  - `createCheckoutSession` takes `gateId` (stored in the session's metadata) and `idempotencyKey`; pass both.
  - The Slack package added `getSlackNotifier(actionLogs)` (`src/lib/slack/get-slack-notifier.ts`), which does nothing when Slack is not connected. Until this package uses it, every gate request, approval and denial writes an `error` action log entry saying Slack is not connected. `src/lib/policy-gates/get-policy-gate-service.test.ts` and `src/integration/historical-routing-diagnostic.test.ts` mock `@/lib/slack/get-slack-client`; point them at the notifier. This package owns `src/integration/historical-routing-diagnostic.test.ts` for that change.

- [ ] Approving with the provider not connected: 409, gate pending, no decision recorded, no action log, no provider factory called
- [ ] Approving with the provider connected: one provider call carrying the gate's idempotency key; the gate shows `succeeded` and the provider reference
- [ ] A provider refusal after the claim: `failed` with the reason; a lost response: `unknown`
- [ ] Two concurrent approvals make at most one provider call
- [ ] The existing dry-run and historical-gate behaviour and tests are unchanged
- [ ] Own tests, `npx tsc --noEmit` and `npx eslint` on the owned files pass
