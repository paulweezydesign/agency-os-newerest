# Webhook safety

AgencyOS receives three webhooks: Stripe (`/api/webhooks/stripe`), Linear (`/api/webhooks/linear`) and Monday.com (`/api/webhooks/monday`). Each route is off until its signing secret is set, and each one checks the provider's signature over the exact bytes it received before it parses anything or touches the database. [Connecting outside services](integrations.md) says how to set each one up.

## The bar every route meets

1. **Off until configured.** Without its secret the route answers 503 and does not read the body, open the database or build a provider client. `NODE_ENV`, Vercel settings, request headers and test fixtures do not change this.
2. **Size cap before reading.** The body is read up to a fixed limit (1 MiB for Stripe and Linear, 256 KiB for Monday.com). A larger body gets 413 and is never held in memory in full.
3. **Signature over the raw bytes.** The signature is checked before any parsing, and a bad, missing or stale signature gets 401.
4. **One application per event.** A verified event is claimed in a ledger in MongoDB under a key that names the change. For Stripe and Linear the key is built only from signed fields; Monday.com signs no part of the body, so its key comes from the event's own `triggerUuid`, item and column. A finished event is answered 200 `duplicate`. While another delivery holds the claim the route answers 409, so the provider sends it again later. A claim that is not finished within 60 seconds lapses and the next delivery applies the event again, so every effect is written to be safe to repeat.
5. **No retry storms for events AgencyOS ignores.** Event types and items AgencyOS does not act on are answered 200 `ignored`, so the provider does not keep retrying them.
6. **A failure while applying releases the claim.** An unexpected error answers 500 and gives the claim up, so the provider's retry can apply the event. Linear's and Monday.com's routes answer 503 the same way when the provider cannot be asked for now (see below).

## Responses by route

| Response | Stripe | Linear | Monday.com |
| --- | --- | --- | --- |
| 503 | `STRIPE_WEBHOOK_SECRET` not set | `LINEAR_WEBHOOK_SECRET` not set; or Linear could not be asked about the assignee for now (5xx, 429 or no answer), with the claim given up | `MONDAY_SIGNING_SECRET` not set, or Monday.com itself (`MONDAY_API_TOKEN`, `MONDAY_BOARD_ID`) not connected; or the item could not be read for now (5xx, 429 or no answer), with the claim given up |
| 413 | Body over 1 MiB | Body over 1 MiB | Body over 256 KiB |
| 401 | `Stripe-Signature` does not match, or its timestamp is more than 5 minutes off | `Linear-Signature` does not match, or `webhookTimestamp` is more than 60 seconds off | The `Authorization` token is missing, not signed with the Signing Secret, expired, or issued for another address |
| 400 | Signed, but not a Checkout Session event AgencyOS can read | Signed, but not a Linear event AgencyOS can read | Signed, but not a Monday.com event AgencyOS can read |
| 409 | Another delivery is applying the same event | Another delivery is applying the same change | Another delivery is applying the same change |
| 200 | `credited`, `already_credited`, `payment_processing`, `payment_failed`, `already_settled`, `awaiting_payment`, `mismatch`, `unknown_session`, `ignored` or `duplicate` | The change applied, `ignored` or `duplicate` | The URL `challenge` echoed, the change applied, `ignored`, `duplicate`, or `error` when the item read was refused for good |

Details per route:

- **Stripe.** Only `checkout.session.completed`, `checkout.session.async_payment_succeeded` and `checkout.session.async_payment_failed` act. A Checkout Session without AgencyOS's metadata (created by something else on the same account) is ignored. A paid session is matched to its stored Deposit request by session id, and the Project is credited only when the amount, currency and metadata match that record. The credit is idempotent on the session id. A completed but unpaid session marks its Deposit request processing (compare-and-set from open), and `async_payment_failed` marks it failed (from open or processing, never from paid). An event that would move a request back, such as a failure after a payment, answers `already_settled` and changes nothing. A payment confirmed after a failure (`async_payment_succeeded`, or `completed` with `payment_status` paid) marks the request paid and credits it once: Stripe holding the money outranks the earlier failure. `unknown_session` releases the claim, but no runtime path stores a Deposit request for a session that already exists, so such a payment is not credited automatically. The ledger key is the event id, which Stripe signs.
- **Linear.** Only issue updates for issues linked to a Task act; other events and unlinked issues are ignored. Only fields that changed in Linear are applied, and a Linear state with no AgencyOS equivalent is logged as a conflict. When the assignee Linear names does not match the Task's by name or email, AgencyOS asks Linear which user the Task's assignee is. If Linear cannot answer for now, the route releases the claim and answers 503, and Linear resends after 1 minute, 1 hour and 6 hours ([Linear webhooks](https://linear.app/developers/webhooks)). The whole event waits, its status change included; if the last resend fails too, or Linear's resends are refused as stale (whether they carry a fresh `webhookTimestamp` is still a live check), the change is lost and nothing is logged. If Linear refuses for good, the Task keeps its assignee and the change is logged as a conflict. An applied change is mirrored to Monday.com beside the response, without holding it up, so Linear's 5-second limit is not spent on it. The ledger key is built from the issue id, `createdAt` and a hash of `updatedFrom` (the values the change replaced), because the `Linear-Delivery` header is not signed.
- **Monday.com.** Monday.com's token covers the address and the time, not the body. So only the board and item ids, which field changed (the event type and column) and the de-duplication key come from the body; the new value is read from the item through the Monday.com API, so a forged or replayed body can only bring a Task in line with what Monday.com holds. When that read fails with a 5xx, a 429 or no answer, the route releases the claim and answers 503 without writing a sync log or posting to Slack, and Monday.com sends the event again (once a minute for 30 minutes). If it still fails at the last retry, the change is lost and nothing is logged. A read Monday.com refuses for good, such as a revoked token, writes one `error` sync log and finishes the event. An applied change is mirrored to Linear beside the response. The URL challenge is answered without a token and touches no storage. The token's audience is checked against the `Host` header plus the route path, so a reverse proxy must pass the original `Host`.

## Known gaps

- Linear and Monday.com events have no version watermark: a late retry of an older change can overwrite a newer one.
- No alert is raised when a paid Checkout Session ends as `mismatch` or `unknown_session`; only Stripe's delivery log shows it.
- A change applied from one tracker reaches the other beside the response; if the platform stops the function before that mirror finishes, the other tracker catches up on the Task's next save.
- None of the routes has received a real delivery yet. The live checks still to do are listed per service in [Connecting outside services](integrations.md).

## Focused regression command

```sh
npx vitest run src/app/api/webhooks src/lib/stripe/webhook-api.test.ts src/lib/stripe/stripe-signature.test.ts src/lib/stripe/deposit-service.test.ts src/lib/stripe/deposit-request-repository.test.ts src/lib/linear/linear-webhook-api.test.ts src/lib/linear/linear-webhook-signature.test.ts src/lib/linear/apply-linear-webhook.test.ts src/lib/monday-sync/monday-webhook-api.test.ts src/lib/monday-sync/monday-webhook-signature.test.ts src/lib/monday-sync/apply-monday-webhook.test.ts src/lib/monday-sync/monday-webhook-mongo.test.ts src/lib/tasks/cross-tracker-mirroring.test.ts src/lib/stripe/deposit-request-mongoose-repository.test.ts src/lib/projects/mongoose-project-repository.deposits.test.ts src/lib/webhooks
```

Set `MONGODB_TEST_URI` to a loopback database whose name contains `test` to also run the MongoDB cases: the event ledger, the Monday.com webhook end to end, the Stripe webhook's credit, the Deposit request store and the Project's once-only credit. Without it those cases are skipped. The Verify AgencyOS workflow (`.github/workflows/verify.yml`) starts a MongoDB 8.0 single-member replica set and sets `MONGODB_TEST_URI` for its `npm test` step, so CI runs these cases.
