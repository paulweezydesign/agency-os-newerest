# Runbooks

## Local bootstrap

```bash
npm ci
cp .env.example .env.local   # set MONGODB_URI; outside services stay off until their variables are set
npm run test:scenarios       # pipeline, artifact and seed scenarios as tests (in-memory, no outside calls)
npm run build                # lint, typecheck, tests, production build
```

Seed users (Credentials): `admin@agencyos.local` / `admin-dev`, `operator@agencyos.local` / `operator-dev`, `client@agencyos.local` / `client-dev` (portal client id `SEED_CLIENT_ID`).

## External API resilience

Every outside service adapter goes through `integrationRequest` (`src/lib/integrations/http.ts`), which uses the shared `withRetry` helper (`src/lib/http/with-retry.ts`: timeout, exponential backoff, `Retry-After`). Reads retry automatically, and so do Exa searches and OpenAI embedding requests, which change nothing. A write retries only when it carries an idempotency key the provider honours (Resend and Stripe, key `policy-gate/<gateId>`; expiring a Checkout Session AgencyOS could not record uses `policy-gate/<gateId>/expire`). Once any attempt of a write may have reached the provider, a failure is reported as `unknown`, never as "not sent".

| Integration | When it is not connected | When the provider fails |
| --- | --- | --- |
| Resend, Stripe (approval effects) | Approval refused with 409 before the gate is claimed; it stays pending. A Deposit also needs `STRIPE_WEBHOOK_SECRET` | Refused by the provider: gate `failed` (502), nothing left AgencyOS; fix the cause and request the action again. Ambiguous: gate `unknown` (503); check the provider before acting |
| Slack | Notices skipped | Written to AgentActionLog as an error; never fails the triggering operation |
| Linear, Monday.com (Task mirror) | Mirror skipped | Written to the sync log with outcome `error`; the Task save still succeeds |
| GitHub, Exa, knowledge base (agent tools) | The tool call fails and names the missing variables | The tool call fails with the provider's scrubbed message |
| Figma (design review attach) | 503 | Logged to AgentActionLog; 400 with an actionable message |

`/dashboard/connections` shows which services are connected and runs a read-only connection test. A changed variable takes effect after a restart or redeploy. Setup for each service is in [Connecting outside services](integrations.md).

Circuit breaker: there is no global breaker; side-channels fail open and sync failures are logged.

## Webhooks

The Stripe, Linear and Monday.com webhook routes answer 503 until their signing secret is set, then verify the provider's signature over the raw body before parsing, and apply each event once through a ledger in MongoDB. [Webhook safety](webhook-safety.md) lists every response; [Connecting outside services](integrations.md) says how to subscribe each one.

## Correlation IDs

Pass `x-correlation-id` (or generate) through task/artifact/gate/Slack paths. Query AgentActionLog by `tenantId` + `correlationId` when debugging a failed approval effect or Figma attach.

## Common failures

- **Figma attach 400** — the link is not a `figma.com/file/<key>` or `/design/<key>` URL, or Figma refused it (the token's account cannot view the file, or the token expired). **503** means `FIGMA_ACCESS_TOKEN` is not set.
- **Approval refused with 409** — the gate's provider is not connected, or a variable is set but unusable (for example a publishable Stripe key or a relative `AGENCYOS_APP_URL`); the message names the variable and the gate stays pending. A Deposit is also refused while `STRIPE_WEBHOOK_SECRET` is not set. Fix it, restart, and approve again. A 409 also means the gate was already decided.
- **Approval refused with 400** — the saved action is not valid (for example a recipient with a display name, or a non-USD deposit); the gate stays pending. A SOW send requested before AgencyOS stored its recipient and content is refused this way: deny it and send the SOW again. A SOW send for a Client without a usable contact email is refused with 400 when it is requested, and no gate is opened.
- **Approval refused with 503, cannot store the Deposit request** — MongoDB could not be reached, or the Deposit request store's indexes could not be built. Nothing reached Stripe and the gate stays pending; approve again once MongoDB is healthy.
- **Gate `failed` (502)** — the provider refused the call and nothing left AgencyOS. Fix the cause and request the action again.
- **Gate `unknown` (503)** — AgencyOS cannot tell whether the provider acted. Check the Resend log or the Stripe Dashboard for the gate's idempotency key `policy-gate/<gateId>` before doing anything else. A Deposit gate whose queue entry says Checkout Session expired, or Checkout complete in Stripe, already holds Stripe's answer: see the Deposit entry below.
- **Portal 404** — ensure Client id matches `SEED_CLIENT_ID` for the seed client user.
- **Deposit paid but not credited** — check the Stripe event destination's delivery log. 401 means `STRIPE_WEBHOOK_SECRET` does not match the destination; 503 means it is not set; an `ignored` thin event means the destination uses thin payloads instead of snapshot; `mismatch` or `unknown_session` means the session does not match a stored Deposit request.
- **Deposit shown as Payment processing** — a delayed payment Stripe has not settled yet; it is credited when `checkout.session.async_payment_succeeded` arrives. **Payment did not go through** means Stripe sent `checkout.session.async_payment_failed` and nothing was credited; if Stripe later confirms the payment for that session, the Deposit becomes paid and is credited once.
- **Deposit gate with an unknown outcome, or possibly interrupted** — find its Checkout Session: the approval queue shows its id when AgencyOS recorded one; otherwise look in the Stripe Dashboard for a session whose metadata `gateId` is the gate's id. Then check whether that session is listed in the Project's Deposits. If it is not, a payment through it would not be credited: do not send its link, and while it is open expire it with `POST /v1/checkout/sessions/<id>/expire` before requesting the Deposit again. When the approval queue says Stripe reports the session expired, request the Deposit again. When it says Checkout is complete in Stripe, check that payment in the Stripe Dashboard first: it may still be processing, no Deposit request holds it, and it is not credited automatically.
- **Tracker issue or item created twice** — the sync log has an earlier error saying the issue or item may already exist: Linear or Monday.com did not answer whether it created the first one. Delete the one the Task is not linked to: the sync log entry that created the linked one carries its id.
- **Sync log: "This change is waiting on a push of this Task"** — a save gave way to a push of the same Task to that tracker that started more than 3 minutes earlier, usually because the platform stopped the function during the push. The first save of the Task after the time the entry names sends the Task to that tracker; if no save is coming, save the Task again after that time. If the entry keeps appearing, check the function's maximum duration: a push to Linear can take a little over two minutes while Linear is failing or rate-limiting.
- **Linear stopped delivering** — Linear may disable a webhook after repeated failed deliveries, and it counts an answer slower than 5 seconds as failed. Re-enable it in Linear's API settings.
- **Tracker change not applied** — read the sync log (`/api/sync-logs`, `/api/monday-sync-logs`). A Task that holds a tracker's change with no sync-log line for it has `could not record the ... sync log entry` in the function log instead. A Monday.com 401 usually means the webhook was not created by the monday app, or a proxy rewrote the `Host` header.

## Incident checklist

1. Capture `correlationId` from the failing request.
2. List AgentActionLog entries for that id.
3. Confirm which outside service failed (Resend, Stripe, Slack, Figma, a tracker) and whether it is connected on `/dashboard/connections`.
4. Retry only idempotent writes; do not re-approve already decided gates. Resolve an `unknown` gate against the provider's own records first.
