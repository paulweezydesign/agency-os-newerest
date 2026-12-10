# 13 — Policy gate effects

**What to build:** Approving a policy gate performs the real action or refuses clearly. Today approval runs in-memory effects and reports `execution: succeeded`.

**Blocked by:** 01 — Resend adapter, 02 — Slack adapter and notifier, 05 — Stripe adapter

**Status:** ready-for-agent

**Owns:** `src/lib/policy-gates/` (all files), `src/lib/stripe/deposit-service.ts`, `deposit-service.test.ts`, new `src/lib/stripe/deposit-request-*.ts`, `src/lib/project-artifacts/send-sow.ts`, `src/lib/demo/` and every test that imports the demo effect runner.

- The effect runner receives `gateId` and `correlationId` and may return `{ provider, id, url? }`. The gate stores it as `effectReference`.
- Before claiming a gate the service awaits a `prepare` step: the saved action is valid and its provider is connected. A provider that is not connected raises `PolicyGateNotConnectedError`; the API answers 409 with a message naming the service and the missing variables, and the gate stays pending and undecided. Dry-run gates never touch a provider.
- `client_email`: send through Resend with idempotency key `policy-gate/<gateId>`.
- `sow_send`: load the SOW artifact, its Project and the Client's contact email, and send the SOW through Resend with the same kind of key. A missing artifact or contact email is an invalid action (400), found before the claim.
- `invoice_or_deposit`: create the Checkout Session with the same kind of key and store a Deposit request (Tenant, Project, gate, session id, link, amount, currency, status `open`).
- After the claim: a failure with `outcome: "not_performed"` is recorded as `failed` with the provider's explanation, and the API says nothing left AgencyOS and the action can be requested again. Anything else is `unknown` and needs reconciliation, as today.
- The Slack notice uses `getSlackNotifier`.
- The demo effect runner becomes a test double in `effects.fake.ts`.

- [ ] Approving with the provider not connected: 409, gate pending, no decision recorded, no action log, no provider factory called
- [ ] Approving with the provider connected: one provider call carrying the gate's idempotency key; the gate shows `succeeded` and the provider reference
- [ ] A provider refusal after the claim: `failed` with the reason; a lost response: `unknown`
- [ ] Two concurrent approvals make at most one provider call
- [ ] The existing dry-run and historical-gate behaviour and tests are unchanged
- [ ] Own tests, `npx tsc --noEmit` and `npx eslint` on the owned files pass
