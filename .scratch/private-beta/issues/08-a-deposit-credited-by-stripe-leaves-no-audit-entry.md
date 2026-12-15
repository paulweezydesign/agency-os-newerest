# 08 — A Deposit credited by Stripe leaves no audit entry

**What to build:** When the Stripe webhook credits a Deposit to a Project, or moves a Deposit request to processing or failed, write one audit entry (AgentActionLog) that names the provider as the actor. Today none is written. **Do this before Stripe is switched on, test mode included.**

**Status:** needs-triage (the owner must choose the actor name, the correlation id and what happens when the entry cannot be written; options and a recommendation below)

**Found:** December 14, during the private-beta readiness work (audit entries, money and logs check).

**The fault.**
- The webhook's runtime has no audit log at all. `StripeWebhookRuntime` holds only `events`, `depositRequests` and `projects` (`src/lib/stripe/webhook-api.ts:19-26`), and `getStripeWebhookRuntime` builds only those three (`src/app/api/webhooks/stripe/get-stripe-webhook-runtime.ts:7-14`).
- `applyCheckoutCompleted` marks the Deposit request paid and adds the amount to the Project's `depositTotal` (`src/lib/stripe/deposit-service.ts:188-196`, stored by `src/lib/projects/mongoose-project-repository.ts:91-99`) and returns. `applyCheckoutPending` and `applyCheckoutFailed` move the request to processing or failed (`deposit-service.ts:134`, `deposit-service.ts:158`). None of them appends an entry. `handleStripeWebhook` only records the event as finished or released (`webhook-api.ts:155-161`).
- What is left behind: the Deposit request's status, the session id in the Project's `creditedDepositSessionIds` (`mongoose-project-repository.ts:96`) and a webhook event record with `finishedAt` (`src/lib/webhooks/mongoose-webhook-event-repository.ts:89-96`). None of these says, in the audit log, which Project received how much, from which event, and when.
- The rest of the money path is audited: approving the Deposit gate appends `policyGates.approve` with the gate (`src/lib/policy-gates/policy-gate-service.ts:427-436`). So the audit log shows a Deposit was requested and a Checkout link was created, then nothing about the money arriving. Task writes, Client and Project writes (in the working tree) and `projects.recordSpend` do write entries (`src/lib/projects/project-service.ts:135-147`).
- A mismatched session (`deposit-service.ts:115`) is acknowledged with 200 and leaves no entry either. That is the one outcome that may mean someone tampered with a session.
- How other provider-driven writes name their actor: the Linear and Monday.com webhooks do not write AgentActionLog entries for the Task changes they apply; they write their own sync log (`src/lib/linear/apply-linear-webhook.ts:148`, `:188`; `src/lib/monday-sync/apply-monday-webhook.ts:215`, `:189`, `:257`). There is no GitHub webhook (`src/app/api/webhooks/` holds only `linear`, `monday`, `stripe`). The one system actor that does write AgentActionLog entries is the Slack notifier, as `agentName: "slack-notifier"` (`src/lib/slack/notify.ts:86-88`). So there is no precedent for a webhook in the audit log; a fixed system name like the notifier's is the nearest one.

**In the private beta:** cannot happen. The route answers 503 unless the Stripe webhook's variables are set (`src/app/api/webhooks/stripe/route.ts:12-18`), and live payments are out of scope (`docs/ship-checklist.md:14`). It starts to matter the first time `stripeWebhook` is configured (`src/lib/integrations/registry.ts:37-42`), in test mode or live. Worst outcome then: money is credited to a Project with no audit entry, so the operator cannot answer "who changed this Project's Deposit total, and when" from the audit log, and a mismatched (possibly forged) session leaves no trace there.

**The fix.** Add `actionLogs: AgentActionLogRepository` to `StripeWebhookRuntime` and to `get-stripe-webhook-runtime.ts`. In `handleStripeWebhook`, after `apply` returns and before `events.finish` (`webhook-api.ts:147-161`), append one entry for each outcome that changed or refused something:
- `credited` and `already_credited` → toolName `deposits.credit`; `payment_processing` → `deposits.markProcessing`; `payment_failed` → `deposits.markFailed`; all `status: "success"`, with `tenantId`, `projectId`, input `{ eventId, eventType, sessionId }` and output the result (outcome, `depositTotal`).
- `mismatch` → `deposits.credit` with `status: "error"`. It has no trusted tenant today: `findMatchingRequest` returns only `{ outcome: "mismatch" }` (`src/lib/stripe/deposit-service.ts:115`, type at `:69`), so `ApplyCheckoutResult` must carry the stored request's `tenantId` and `projectId` for it.
- Nothing for `unknown_session`, `awaiting_payment`, `duplicate`, `ignored` (nothing changed and no tenant is known).

Options to decide:
1. **Actor.** (a) `agentName: "stripe-webhook"`, like `"slack-notifier"`. (b) The gate's `decidedBy` (the operator who approved). Recommend (a): the operator did not make this write; the gate's own entry already names them.
2. **Correlation id.** (a) `stripe-<event id>`: one per delivery, signed by Stripe (`webhook-api.ts:134-135`). (b) The approving gate's `correlationId`, which ties request, approval and payment together but needs a gate read. Recommend (a), with `gateId` from the Deposit request in the entry's input so the chain can still be followed.
3. **When the entry cannot be written.** (a) Throw: the claim is released (`webhook-api.ts:150-153` pattern), the route answers 500, Stripe resends, and the resend reaches `already_credited` and writes the entry. Nothing is undone; the credit is idempotent on the session (`mongoose-project-repository.ts:87-99`). (b) Log the failure and finish anyway. Recommend (a). Its cost: if the append succeeds and `events.finish` then fails, the resend writes a second entry for the same credit; acceptable for an append-only log.

**How to prove it.** In `src/lib/stripe/webhook-api.test.ts`, with an in-memory action log in the runtime:
- a paid `checkout.session.completed` appends exactly one entry with `agentName "stripe-webhook"`, `toolName "deposits.credit"`, the stored tenant, Project, amount and `depositTotal`, and `correlationId "stripe-<event id>"` (fails today: there is no log to append to);
- the same event delivered three times leaves one `credited` entry and no further entry for the `duplicate` deliveries;
- `async_payment_failed` appends `deposits.markFailed`; a mismatched session appends one `status: "error"` entry;
- an action log whose `append` rejects makes `handleStripeWebhook` throw, releases the event claim, and the next delivery appends the entry with outcome `already_credited`.
Running app: with Stripe in test mode, pay one Deposit and confirm one `deposits.credit` document in `agentactionlogs`.

**Not in this ticket.** Audit entries for the Linear and Monday.com webhooks' Task changes (they keep their own sync logs today). The Checkout Session creation itself, which is covered by the gate's `policyGates.approve` entry. A page that lists the audit log (`docs/ship-checklist.md:128`).

## Comments

- December 14: the page that lists the audit log, cited above as `docs/ship-checklist.md:128`, now exists (`/dashboard/audit-log`), so the checklist no longer lists it as missing and that line number no longer points at it.
