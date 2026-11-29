# Webhook availability and local fixture safety

The Linear, Monday and Stripe HTTP webhook routes are disabled in every runtime, including development and test. They return `503 {"error":"Live webhooks are not configured"}` before parsing requests, constructing a provider client, or initializing storage. Adding a secret, changing `NODE_ENV`, or supplying a fixture signature or header does not enable them.

## Local fixtures

Test the synthetic domain handlers directly with injected in-memory dependencies; do not expose a fixture receiver over HTTP. The Linear and Monday fixtures use simplified event formats, and the Stripe fixture signature is not production signature verification. Direct tests cover valid tracker updates and synthetic deposits as well as rejection before storage for invalid inputs. No live delivery or provider authentication is implied.

## Before any live webhook integration

Keep these deployed routes unavailable until a separately reviewed implementation provides provider-specific verification over the original request bytes, configured server-side secrets, authenticated tenant/account binding, full event-schema handling, replay protection/idempotency, and tests proving invalid events cannot initialize storage or mutate data. In particular, the current deposit fixture does not establish safe handling of repeated real payment events.

No provider settings, signing secrets, endpoint subscriptions, credentials, or deployed services were changed by this guard.

## Focused regression command

```sh
npm test -- --run src/app/api/webhooks/webhook-routes.test.ts src/lib/linear/linear-webhook-api.test.ts src/lib/monday-sync/monday-webhook-api.test.ts src/lib/stripe/webhook-api.test.ts
```
