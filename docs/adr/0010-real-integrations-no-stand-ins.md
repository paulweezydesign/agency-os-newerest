---
title: "Real integrations, no stand-ins at runtime"
---

Status: implemented on 2026-12-10. No adapter has made a live call yet; each service needs one with the owner's credentials, starting with its connection test.

## Decision

The owner's instruction on 2026-12-10: replace every in-memory stand-in with the real service. "Just wire it up and don't use it until we need it." The earlier choice to ship stand-ins was not the owner's.

This replaces the "in-memory in v1" notes in [ADR-0006](0006-figma-deep-link-design-review.md) and [ADR-0007](0007-external-api-retries.md).

1. **No stand-in is constructed by runtime code.** Test doubles live in `*.fake.ts` files, in `testing/` directories, or as `createInMemory*` repositories beside their port. `src/lib/integrations/no-stand-ins.test.ts` fails the build when a file that ships in the app imports one of them or refers to an in-memory factory.
2. **Every outside service is a real HTTP adapter** behind its existing port, written on `fetch` through `integrationRequest` (`src/lib/integrations/http.ts`), which uses the `withRetry` seam from ADR-0007. No vendor SDKs.
3. **Inert until configured.** The registry (`src/lib/integrations/registry.ts`) owns every variable name. A service does nothing until its required variables are set. A requested operation (an approval effect, an agent tool call, a Figma attach, a knowledge base call) then fails with `IntegrationNotConfiguredError`, which names the service and the missing variables. An automatic side effect (a Slack notice, a tracker mirror on a Task save) is skipped and never fails the operation that triggered it.
4. **An approval never reports something that did not happen.** The service checks that the provider is connected and that the saved action is valid before it claims the gate, so a refused approval leaves the gate pending. After the claim, a failure is recorded as `failed` when the provider refused (nothing left AgencyOS) and `unknown` when the outcome is ambiguous. Writes that the provider can de-duplicate (Resend, Stripe) carry the key `policy-gate/<gateId>`. Expiring a Checkout Session that AgencyOS could not record carries `policy-gate/<gateId>/expire`: Stripe refuses a key reused on another endpoint.
5. **Credentials come only from the server environment** and are scrubbed from errors and logs.
6. **No live calls in tests.** Adapters are tested against a scripted fetch with responses taken from the provider's documentation. The test setup (`vitest.setup.ts`) removes every integration credential and refuses fetch to any host but loopback, so a test cannot reach a provider even inside a deployment build.
7. **Webhooks verify the original request bytes** before parsing, answer 503 until their secret is set, and apply each event once through a ledger in MongoDB.

Design reviews, change requests, UAT checklists and the knowledge base moved from process memory to MongoDB (ADR-0001). Review, change request and UAT decisions use compare-and-set updates, so two decisions cannot both win.

## Consequences

- Setting a service's variables switches on real sends, charges, pull requests and searches. [Connecting outside services](../integrations.md) lists each one's variables, credential scopes, webhook settings and connection test.
- A changed variable takes effect after a restart or redeploy. Agents keep the clients they were built with until then.
- The `seed` and `demo` npm scripts ran in-memory scenarios. They are now plain tests (`npm run test:scenarios`); there is no runtime seed.
- Some behaviour rests on details the providers document only in part: Monday.com signs only webhooks that a monday app creates, and GitHub does not document opening a pull request whose only commit is empty. Each is listed as a live check in the integrations guide.
