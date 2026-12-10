# Real integrations: no stand-ins at runtime

Status: ready-for-agent

## Decision

The owner's instruction on 2026-12-10: every in-memory stand-in is replaced by the real service. "Just wire it up and don't use it until we need it." The earlier choice to ship stand-ins was not the owner's.

This replaces the "in-memory in v1" notes in ADR-0006 and ADR-0007.

## What is a stand-in today

Outside services whose factory returns an in-memory client: Resend (email), Stripe, Slack, GitHub, Linear, Monday.com, Figma, Exa. The knowledge base uses a hash function in place of an embedding model and keeps documents in memory. Design reviews, change requests and UAT checklists are kept in process memory. Approving a `sow_send` policy gate does nothing but record itself. The three webhook routes answer 503 in every runtime.

## Rules

1. **No stand-in is constructed by runtime code.** Test doubles live in `*.fake.ts` files (clients, embeddings, effect runner) or beside a repository port (the existing convention for `createInMemory*Repository`). A guard test fails the build if a non-test source file imports a fake or constructs an in-memory repository.
2. **Every outside service is a real HTTP adapter** behind its existing port, written on `fetch` through `integrationRequest` (`src/lib/integrations/http.ts`). No vendor SDKs.
3. **Inert until configured.** A service does nothing until its server environment variables are set. Two behaviours, depending on who asked:
   - *Requested operations fail closed.* An approval effect, an agent tool call, a Figma attach or a knowledge base call raises `IntegrationNotConfiguredError`, which names the service and the missing variable names. Nothing pretends to succeed.
   - *Automatic side-channels are skipped.* Slack notices and tracker mirroring on a Task save do nothing when their service is not connected. They must never fail the operation that triggered them.
4. **An approval never reports something that did not happen.** The service checks the provider is connected and the saved action is valid before it claims the gate, so a refused approval leaves the gate pending. After the claim, a failure is recorded as `failed` when the provider refused (nothing left AgencyOS) and `unknown` when the outcome is ambiguous.
5. **Credentials come only from the server environment.** They never appear in an error message, an action log, a sync log, a test fixture or chat. Pass them to `integrationRequest` as `secrets` so they are scrubbed.
6. **No live calls in tests and none from agents.** Adapters are tested against `createScriptedFetch` (`src/lib/integrations/testing/scripted-fetch.ts`), asserting the exact request and mapping responses taken from the provider's official documentation.
7. **Webhooks verify the original request bytes.** A route answers 503 when its signing secret is not configured, 401 for a bad or stale signature, and only then parses, de-duplicates and applies the event (see `docs/webhook-safety.md` for the bar).
8. **Outbound URLs are built from constants plus encoded path segments.** No host, scheme or path prefix ever comes from user input.

## Foundation (already in the tree)

Read these before writing an adapter.

- `src/lib/integrations/registry.ts`: `INTEGRATIONS` lists each service, its label, purpose and variable names. `readIntegration(id)`, `requireIntegration(id)`, `isIntegrationConfigured(id)`, `notConfiguredError(id)`, `describeIntegration(id)`, `listIntegrations()`. `IntegrationValues<"resend">` is the typed config an adapter receives. The registry is the single owner of variable names; do not read `process.env` anywhere else for these.
- `src/lib/integrations/errors.ts`: `IntegrationError` (`service`, `status`, `outcome`, `retryable`), `IntegrationNotConfiguredError`, `findIntegrationError(error)`.
- `src/lib/integrations/http.ts`: `integrationRequest(options)`, `bearerJsonHeaders`, `readString`, `sanitizeProviderText`.
- `src/lib/http/with-retry.ts`: the retry seam from ADR-0007, used by `integrationRequest`.

## Environment variables

| Service id | Required | Optional |
|---|---|---|
| `resend` | `RESEND_API_KEY`, `AGENCYOS_EMAIL_FROM` | `AGENCYOS_EMAIL_REPLY_TO` |
| `stripe` | `STRIPE_SECRET_KEY`, `AGENCYOS_APP_URL` (or `AUTH_URL`) | |
| `stripeWebhook` | `STRIPE_WEBHOOK_SECRET` | |
| `slack` | `SLACK_BOT_TOKEN` | `SLACK_CHANNEL` (default `#agencyos-ops`) |
| `github` | `AGENCYOS_GITHUB_TOKEN` | |
| `linear` | `LINEAR_API_KEY`, `LINEAR_TEAM_ID` | |
| `linearWebhook` | `LINEAR_WEBHOOK_SECRET` | |
| `monday` | `MONDAY_API_TOKEN`, `MONDAY_BOARD_ID` | `MONDAY_STATUS_COLUMN_ID`, `MONDAY_ASSIGNEE_COLUMN_ID`, `MONDAY_DESCRIPTION_COLUMN_ID`, `MONDAY_STATUS_LABEL_TODO`, `MONDAY_STATUS_LABEL_IN_PROGRESS`, `MONDAY_STATUS_LABEL_DONE` |
| `mondayWebhook` | `MONDAY_SIGNING_SECRET` | |
| `figma` | `FIGMA_ACCESS_TOKEN` | |
| `exa` | `EXA_API_KEY` | |
| `openai` | `OPENAI_API_KEY` | `AGENCYOS_EMBEDDING_MODEL` (default `text-embedding-3-small`) |

An adapter that finds a variable set but unusable (for example `AGENCYOS_APP_URL` is not an absolute URL) raises an `IntegrationError` that names the variable, never its value.

## Adapter conventions

Per service directory `src/lib/<dir>/`:

| File | Holds |
|---|---|
| `<name>-client.ts` | The port type and the error class. No in-memory code. |
| `<name>-http-client.ts` | `create<Name>HttpClient(config, deps?)` and `verify<Name>Connection(config, deps?)`. `deps` is `{ fetch?, sleep? }` for tests. |
| `<name>-http-client.test.ts` | Scripted-fetch tests of the adapter. |
| `<name>-client.fake.ts` | The former in-memory client, unchanged in behaviour. Test-only. |
| `get-<name>-client.ts` | The factory. Signature unchanged. |

- **Factory.** `get<Name>Client()` returns the HTTP adapter when `readIntegration(id).configured`, otherwise a typed disconnected client whose every method throws `notConfiguredError(id)` (async methods reject, sync methods throw). Do not cache across calls unless the adapter holds a lookup cache; keep any existing `reset…ForTests` export working.
- **Error class.** `<Name>ClientError` extends `IntegrationError` with constructor `(message, details?)` so existing `new <Name>ClientError("…")` call sites and fakes keep working. Pass `createError` to `integrationRequest`. Linear and Monday gain `LinearClientError` and `MondayClientError`.
- **Retries.** Reads retry automatically. A write is `retry: "safe"` only when it carries an idempotency key the provider documents; otherwise leave the default.
- **Provider-level failures inside a 2xx** (Slack `ok: false`, GraphQL `errors`) are turned into the client error class with `outcome: "not_performed"` unless the provider documents otherwise.
- **`verify<Name>Connection`** makes one read-only identity call (for example Slack `auth.test`) and returns `{ account: string }`. It must not send, create or bill anything. Where every call is billed (Exa), return `{ account }` only if the provider documents a free identity endpoint; otherwise export nothing and say so in the report.
- **Test-only helpers** (contract suites shared by an in-memory and a Mongoose repository, scripted fetch) live in a `testing/` directory. Runtime code never imports from one.
- **Official documentation is the source of truth** for endpoints, headers, body encoding, response and error shapes, idempotency and limits. Fetch it; do not rely on memory. Put the documentation URL in a comment above each call.

Reading documentation from the sandbox:

```sh
curl -sS -L -A 'Mozilla/5.0 (docs)' '<official docs url>' -o /tmp/claude-0/s/001571369537/scratchpad/apidocs/<name>.html
python3 -I /tmp/claude-0/s/001571369537/scratchpad/tools/html2txt.py /tmp/claude-0/s/001571369537/scratchpad/apidocs/<name>.html > /tmp/claude-0/s/001571369537/scratchpad/apidocs/<name>.txt
```

Never send a request to a provider's API host, and never put this project's or its owner's name in any outbound request.

## Behaviour by service

**Resend.** `sendEmail` gains an optional `idempotencyKey`. The adapter sends plain text from `AGENCYOS_EMAIL_FROM`. Approval effects pass `policy-gate/<gateId>` as the key so a repeated approval cannot send twice.

**Stripe.** `createCheckoutSession` creates a one-off payment Checkout Session in USD with `tenantId`, `projectId` and `gateId` in metadata and an idempotency key. Project amounts are in dollars; Stripe wants cents. `constructWebhookEvent` verifies the `Stripe-Signature` header over the raw payload with a timestamp tolerance.

**Slack.** `chat.postMessage` to `SLACK_CHANNEL`. A 200 with `ok: false` is a failure. The notifier is a no-op when Slack is not connected.

**GitHub.** A pull request cannot be opened from a branch with no commits beyond its base, so the branch is created with one empty commit. The adapter never merges (ADR-0004). Reject repository names with empty, `.` or `..` segments.

**Linear, Monday.com.** Status and assignee mirror; title and description stay AgencyOS-owned (ADR-0003). Outbound mirroring is fail-open: a provider failure is written to the sync log with outcome `error` and the Task save still succeeds. Inbound events apply only the fields that actually changed in the tracker, so a status change there cannot wipe an AgencyOS assignee. A tracker state with no AgencyOS equivalent is logged as a conflict and changes nothing.

**Figma.** `getFile` resolves the file name for a design review link (ADR-0006).

**Exa.** `search` returns title, URL and a snippet.

**Knowledge base.** Embeddings come from OpenAI. Documents are stored in MongoDB with the embedding and the model that produced it (ADR-0001). Ingesting a `sourceId` again replaces that document. Queries rank by cosine similarity in the application over the tenant's documents embedded with the current model.

**Design reviews, change requests, UAT.** MongoDB repositories behind the existing ports, tenant-scoped, with compare-and-set updates so two decisions cannot both win.

**Policy gate effects.** `client_email` and `sow_send` send through Resend; `invoice_or_deposit` creates the Checkout Session and stores the Deposit request with its link. The provider's message or session id is saved on the gate.

**Webhooks.** Stripe credits a Deposit exactly once, from the amount AgencyOS recorded when it created the session. Linear and Monday.com apply tracker changes to Tasks.

## Packages

Each has a ticket in `issues/`. A package owns the files its ticket lists and edits nothing else.

| # | Package | Depends on |
|---|---|---|
| 01 | Resend adapter | foundation |
| 02 | Slack adapter and notifier | foundation |
| 03 | Figma adapter | foundation |
| 04 | Exa adapter | foundation |
| 05 | Stripe adapter | foundation |
| 06 | GitHub adapter | foundation |
| 07 | Linear adapter | foundation |
| 08 | Monday.com adapter | foundation |
| 09 | Design reviews in MongoDB | 03 |
| 10 | Change requests in MongoDB | foundation |
| 11 | UAT checklists in MongoDB | foundation |
| 12 | Knowledge base: OpenAI embeddings and MongoDB | 04 |
| 13 | Policy gate effects | 01, 02, 05 |
| 14 | Stripe webhook and Deposit records | 13, 15 |
| 15 | Linear mirroring and webhook, webhook event ledger | 02, 07 |
| 16 | Monday.com mirroring and webhook | 08, 15 |
| 17 | Connections page | every adapter |
| 18 | Guard test, seed and demo scripts, documentation | all |
| 19 | Approval queue and Deposit display | 13 |

## Checks

Every package runs its own tests plus `npx tsc --noEmit` and `npx eslint <its files> --max-warnings 0`. The whole change passes `npm run build` (lint, typecheck, tests, production build). MongoDB repositories also get opt-in tests behind `MONGODB_TEST_URI`, following `src/lib/agent-runs/mongoose-agent-run-repository.test.ts`.

Not verifiable from the sandbox: any live call. Each service still needs one real call with the owner's credentials, starting with `verify<Name>Connection`.
