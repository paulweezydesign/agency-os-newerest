---
title: "Architecture"
---

## Shape

AgencyOS is a **Next.js 15 App Router monolith** hosting Auth.js, MongoDB/Mongoose, and Mastra-ready agent seams in one deployable unit. See ADR-0002.

## Auth + portal

Auth.js v5 with roles `admin`, `agent-operator`, and `client`. Operators sign in with GitHub OAuth and are authorized by allowlisted numeric account ID. The allowlist is rechecked on every session read and in middleware, so the role stored in the token is never trusted on its own. A Credentials provider for the seed accounts is registered only in local development with `AGENCYOS_ENABLE_DEMO_AUTH=true`. See `docs/private-beta-auth.md`.

Operators use `getSessionContext` + `resolveDashboardAccess` for `/dashboard`. Clients use `resolvePortalAccess` for `/portal` (seed `clientId` binding). The only client identity is the seed account, so the portal has no sign-in outside local development yet. Middleware redirects mismatched roles.

## Data

MongoDB is the primary store (ADR-0001). `connectMongo` is a Next-safe singleton. Documents carry `tenantId`; v1 runs one tenant in practice. The operator pilot keeps its leads in a separate `agencyos_pilot_*` database.

Design reviews, change requests, UAT checklists, Deposit requests, the webhook event ledger and the Research knowledge base (documents with their OpenAI embeddings) are stored in MongoDB too. Review, change request and UAT decisions use compare-and-set updates, so two decisions on the same record cannot both win.

In-memory repositories (`createInMemory*`) exist only as test doubles beside their ports. `src/lib/integrations/no-stand-ins.test.ts` fails the build if code that ships in the app imports a `*.fake.ts` module or a `testing/` directory, or uses an in-memory factory (ADR-0010).

## Audit trail

What a person or an agent did is recorded in `AgentActionLog` (collection `agentactionlogs`). An entry holds the tenant, who acted, the action's name, its validated input, its result, a correlation id, and the Client, Project or Task it concerns.

- **An operator's writes.** Creating or changing a Task, creating a Client or a Project, recording spend and binding a repository each leave exactly one entry, in the caller's tenant, with status `success`. The services write it after the record, not the API handlers or the Server Actions: `ClientService.create` (`clients.create`), `ProjectService.create` (`projects.create`), `recordSpend` (`projects.recordSpend`), `bindGithubRepo` (`projects.bindGithubRepo`), and the Task service (`tasks.create`, `tasks.update`). Client and Project entries carry the Client's id, and Project entries the Project's id too. An operator's run of the client pipeline leaves one `clientPipeline.run` entry, written by `handleRunClientPipeline`, not by the pipeline service. "Who acted" is the operator's role (`admin` or `agent-operator`), not the person.
- **The correlation id.** It is the request's `x-correlation-id` header, or a new UUID when there is none. One function reads it, `readCorrelationId` in `src/lib/agent-action-logs/correlation-id.ts`, for the Client, Project, Task and client pipeline handlers. The dashboard's Client, Project, Task and artifact Server Actions send a new UUID as that header on each submit.
- **Agents, gates and workflows.** Each agent tool writes its own entry, a policy gate writes one when it is requested and one when it is decided (`policyGates.*`), and the client pipeline workflow writes one per checkpoint (`clientPipeline.workflow.*`). A gate's entries name the signed-in account that asked for it or decided it, not only its role.
- **When the entry cannot be written.** A Client or Project write is taken back: a new record is deleted, a repository binding is put back, and recorded spend has its own amount subtracted again (so a spend another request recorded meanwhile stays), all before any Budget alert is raised. The operator is told "Nothing was saved because the audit log could not be written. Try again." (HTTP 503), so a retry makes exactly one record. If taking it back fails too, the message is "The change was saved, but the audit log could not be written. Tell an administrator before repeating it." A pipeline run cannot be taken back; it is reported as saved without its entry. A policy gate's decision is never taken back: when its `policyGates.approve` entry cannot be written, whether the outcome was a success, a failure or unknown, the outcome stands, the approval answers as it would have, and a `[policy-gates]` line names the gate and the error's class. A gate request whose `policyGates.request` entry cannot be written is ticket 38, and a Task write's, ticket 37. A service built without an audit log refuses a write that names who acted in the same way, rather than logging to memory ([ADR-0010](adr/0010-real-integrations-no-stand-ins.md)).
- **Recording spend.** `recordSpend` adds the amount with one atomic MongoDB `$inc` (`ProjectRepository.addSpendByTenantAndId`) instead of reading the spend and writing back the sum, so two spends recorded on one Project at the same moment both count. The audit entry's output and the Budget alerts use the Project that update returns, which holds the running total at that moment. If another spend's entry then fails and that spend is taken back, this entry's output and any alert it raised still include it. A request repeated after the first one succeeded still counts twice; that needs an idempotency key and is not built.
- **Reading it.** Operators read the entries of their own tenant at `/dashboard/audit-log`: newest first, 50 to a page, with "Older entries" and "Newest entries" links and a filter by correlation id. The page reads through `AgentActionLogRepository.listPage`, which reads at most one entry more than the page holds. Its cursor is the oldest shown entry's time and `_id`; a cursor the page did not write shows the newest page. The read is served by two indexes, `{ tenantId, timestamp, _id }` and `{ tenantId, correlationId, timestamp, _id }`. One handler, `handleListAuditLog` in `src/lib/agent-action-logs/audit-log-api.ts`, lets only an admin or agent operator read it, and takes the tenant only from the session. Each entry's heading is a plain-words name from `src/app/dashboard/audit-log/audit-entry-display.ts`, such as "Client created: Acme Co" or "Spend recorded: Website"; an action without one shows its tool name.
- **Entries already in a hosted database.** Before this design, `main` wrote `clients.create` and `projects.create` in the API handlers, and Production ran that code. Its `clients.create` entries have no `clientId`; the page takes the Client's id from the entry's output instead, so they still link to their Client. Its `projects.create` entries carry the Project's id but not the Client's, so they link to their Project only. Its model also declared the indexes `{ tenantId: 1, timestamp: -1 }` and `{ tenantId: 1, correlationId: 1 }`. Mongoose builds the two new indexes on the next deploy but never drops an old one. Both old ones are harmless, because each is a prefix of a new one; they only cost a little on every write. To drop them by hand: `db.agentactionlogs.dropIndex("tenantId_1_timestamp_-1")` and `db.agentactionlogs.dropIndex("tenantId_1_correlationId_1")`. The single-field `tenantId` and `correlationId` indexes stay: the schema still declares them.
- **What leaves no entry.** A caller who is refused (no session, a Client user, another tenant, an invalid body) writes nothing, the entry included. System writes that name no actor leave none: the local seeds, the portal's example Client, and the Deposit credit that Stripe's webhook applies (`.scratch/private-beta/issues/08-a-deposit-credited-by-stripe-leaves-no-audit-entry.md`). A change that a tracker's webhook applies to a Task is in the sync logs instead.

## Outside services

Resend, Stripe, Slack, GitHub, Linear, Monday.com, Figma, Exa and the OpenAI embeddings each have a small HTTP adapter written on `fetch` through `integrationRequest` (`src/lib/integrations/http.ts`), which applies the timeout and retry rules of ADR-0007 and scrubs credentials from errors. No vendor SDKs. Agent chat, agent memory, eval runs and the job kickoff reach the model through Mastra: straight to OpenAI by default, or through Vercel AI Gateway with `LLM_PROVIDER=gateway` (`src/lib/llm/model.ts`). [What ships](ship-checklist.md#what-ships) says which the beta uses. Agent runs and draft suggestions reach OpenAI through Mastra with `OPENAI_API_KEY`. `src/lib/integrations/registry.ts` owns the variable names of every service; the model switch is read in `src/lib/llm/model.ts`.

A service stays disconnected until its server environment variables are set (ADR-0010). A requested operation (an approval effect, an agent tool call, a Figma attach, a knowledge base call) then fails with `IntegrationNotConfiguredError`, which names the missing variables. An automatic side effect (a Slack notice, a tracker mirror on a Task save) is skipped and never fails the operation that triggered it. An approval checks that its provider is connected before it claims the gate, and records `failed` or `unknown` honestly when the provider call does not succeed. See `docs/integrations.md` for each service and `docs/webhook-safety.md` for the webhook routes.

## Domain modules (`src/lib`)

| Area | Responsibility |
| --- | --- |
| `clients` / `client-pipeline` | Tenant Client CRUD + lead-score branching (prospect → qualify → nurture/onboard) with policy-gated email |
| `projects` / `tasks` / `agent-action-logs` | Engagement SoR, task board, correlation-id audit trail |
| `project-artifacts` | Brief → SOW → MVP scaffold; SOW send is policy-gated |
| `policy-gates` | Human approve/deny for client email, SOW send, invoice/deposit; an approval runs the real effect (Resend email or Stripe Checkout) once |
| `linear` / `monday-sync` | Tracker mirrors (AgencyOS tasks remain SoR) |
| `github` | Repo bind + agent open-PR (no merge) |
| `exa` / `rag` | Research web search (Exa) + knowledge base ingest/query (OpenAI embeddings in MongoDB) |
| `design-reviews` / `figma` | Asset URL and/or Figma deep-link; portal annotate/approve/reject |
| `change-requests` / `uat` | CR impact + dual approve; UAT checklist sign-off (no e-sign) |
| `slack` / `stripe` / `email` | Ops notifications, Checkout deposits, Deposit requests + payment webhook, Resend email |
| `http/with-retry` | Shared timeout + exponential backoff for external calls |
| `integrations` | Service registry, `integrationRequest`, connection tests for the Connections page, scripted fetch for tests |
| `webhooks` | Raw-body reader with a size cap and the event ledger that applies each verified webhook once |
| `agent-runs` | Bounded fictional Task → brief run through OpenAI; off by default, needs a MongoDB replica set (ADR-0008) |
| `operator-pilot` | Opt-in, no-send lead pilot for one operator, with optional AI draft suggestions (ADR-0009) |
| `demo` | Test-only scenarios (`npm run test:scenarios`) and the local workflow demo's tests |

## UI surfaces

- `/dashboard` — agency operators (clients, projects, tasks, artifacts, design reviews)
- `/dashboard/policy-gates` — approval queue for client-facing and money actions
- `/dashboard/connections` — which outside services are connected, with a read-only connection test
- `/dashboard/agents` — chat with the Project Manager, the seed teammates and the specialists (spawned teammates) the Project Manager brought on for a Project, listed under **Specialists** with their Project and Client; a specialist's chat is at `/dashboard/agents/spawned:<id>`
- `/dashboard/operator-pilot` — the opt-in pilot; returns not found unless enabled
- `/portal` — client status, artifacts, design review decisions
- `/api/*` — thin route handlers calling `*-api.ts` handlers with RBAC
- `/api/webhooks/{stripe,linear,monday}` — signed provider webhooks; 503 until their secret is set

## ADRs

See `docs/adr/` (Mongo SoR, Mastra-in-monolith, tracker sync, agent PR not merge, defer e-sign / Stripe deposits, Figma deep-link, external API retries, bounded synthetic agent execution, operator-requested draft suggestions, real integrations with no stand-ins).
