---
title: "AgencyOS — Implementation Plan"
---

Living task board. Update status as slices ship. Decisions live in `CONTEXT.md` and `docs/adr/`.

## Reading this board

Last reconciled with the code on 2026-12-14; the table below was brought up to date on 2026-12-20. What is left before the private beta goes live is in [the ship checklist](ship-checklist.md).

`done` means built and covered by tests. It does not mean connected to the live service. The stand-ins are gone: every outside service has a real adapter that stays off until its server environment variables are set ([ADR-0010](adr/0010-real-integrations-no-stand-ins.md)). Which are on for the beta is in [What ships](ship-checklist.md#what-ships). The table below says what is real today.

| Area | State today |
| --- | --- |
| Hosting | Vercel. Pushes to `main` deploy to Production; other branches and pull requests get Preview deployments. Three Vercel projects build the repository today. The beta's is `agency-os-newerest` in the `pwdesigns-new-team` team, chosen on 2026-12-14 ([ship checklist](ship-checklist.md), step 3) |
| Health check and hosted operations | `GET /api/health` answers 200 or 503 from one database `ping`. `docs/runbooks.md` covers hosted logs, rolling back, stopping access and what to check after an incident. On the hosted site the health check has been run ([ship checklist](ship-checklist.md), steps 8 and 9), the ten-minute check of 2026-12-17 read the hosted logs, and an uptime monitor has watched the health check since 2026-12-18 (step 10). Rolling back and stopping access have not been carried out there yet |
| Response headers | Every page carries a Content-Security-Policy with a nonce made for each request, which limits scripts, styles and every other source to AgencyOS itself (images may also be `data:` and `blob:` URLs); API routes and static files carry `frame-ancestors 'none'`; every response carries `X-Frame-Options: DENY`, `nosniff`, a referrer policy and a permissions policy, and no `X-Powered-By` |
| Who may call what | Every route, Server Action and page is listed with its rule and the test that pins it (`docs/private-beta-auth.md`); the list fails when a new one has no rule |
| Backups | `scripts/backup` backs up, checks, restores and verifies one database; rehearsed locally with every kind of record the app stores (`docs/data-safety.md`). The beta's database was first backed up, and one restore of that backup rehearsed, on 2026-12-17 ([ship checklist](ship-checklist.md), steps 11 and 12) |
| Release checks | `npm run prod:check` (the production build over HTTP), `npm run ui:check` (accessibility of every page state), `npm run ui:smoke` (the acceptance list in a browser), `npm run check:db-roles` (the database roles, with access control on). All local; none replaces the check on the hosted site |
| Database roles | The app needs `readWrite` on its own database only, backup needs `read`, restore needs `readWrite` on its target. Proven on a local MongoDB with access control on (`docs/data-safety.md`). The beta's own database user, with `readWrite` on that database only, was created on 2026-12-15 ([ship checklist](ship-checklist.md), step 5); the proof itself has not been run on the hosted cluster |
| Audit log | An operator's write to a Task, Client or Project, each policy gate request and decision, each pipeline run and each agent tool leaves an entry. So does Stripe's webhook when it credits a Deposit, marks its payment processing or failed, or refuses a Checkout Session that does not match its Deposit. Operators read them at `/dashboard/audit-log`, 50 to a page, newest first (`docs/architecture.md`, Audit trail) |
| A page that fails to render | Shows AgencyOS's own error page with a way on and a reference to quote, never the error |
| Operator sign-in | GitHub OAuth, allowlisted by numeric account ID; the round trip was accepted on the protected Preview. Seed passwords work only in local development; every session ends 7 days after sign-in |
| Client portal sign-in | Local development only. The seed client account is the only client identity |
| Clients, Projects, Tasks, audit log, policy gates, artifacts, budget alerts, spawned agents, workflow runs, agent runs, tracker sync logs | Stored in MongoDB |
| Design reviews, change requests, UAT checklists, Deposit requests, webhook event ledger | Stored in MongoDB. Review, change request and UAT decisions use compare-and-set updates |
| Research knowledge base | Documents and their OpenAI embeddings stored in MongoDB. Needs `OPENAI_API_KEY` |
| Resend, Stripe, Slack, GitHub, Linear, Monday.com, Figma, Exa | Real HTTP adapters, off until their variables are set. [What ships](ship-checklist.md#what-ships) says which are on for the beta. For one that is off, a requested action fails and names the missing variables; Slack notices and tracker mirrors are skipped. Setup: `docs/integrations.md` |
| Approving a client email, SOW send or deposit | Sends through Resend or creates the Stripe Checkout Session, once. Refused while the provider is not connected (for a deposit, also while the Stripe webhook is not); the gate stays pending |
| Stripe, Linear and Monday.com webhooks | Verify the provider's signature over the raw body and apply each event once. Answer 503 until their signing secret is set. [What ships](ship-checklist.md#what-ships) says which are set for the beta |
| Which services are connected | `/dashboard/connections`, with a read-only connection test for each service that offers one |
| Agent chat (Project Manager and teammates) | Calls each agent's model: `MASTRA_MODEL_<AGENT>`, then `MASTRA_MODEL`, default `openai/gpt-4o-mini`. `LLM_PROVIDER=gateway` sends the call through Vercel AI Gateway; otherwise it goes to OpenAI with `OPENAI_API_KEY` ([What ships](ship-checklist.md#what-ships) says which the beta uses). Without the provider's credential (that key, or something for the gateway to sign in with), or while `OPENAI_BASE_URL` is set, chat answers 503 at once and says why. Task tools write to MongoDB; the GitHub, Exa and knowledge base tools use the real adapters. Each operator's chat with each agent is kept in MongoDB with Mastra's observational memory ([Agent memory](agent-memory.md)) |
| Durable client pipeline (dry run) | Local development and Vercel Preview only, behind `AGENCYOS_DRY_RUN_WORKFLOW`. Production shows the older, non-durable pipeline form |
| Bounded agent run (Task to brief) | Built, off by default, rejected in production. Never run against the live provider |
| Operator pilot and AI draft suggestions | Built, off by default, cannot be enabled in Vercel Production. One live suggestion recorded on 2026-12-06 |

## Product spine (locked)

| Decision | Choice |
| --- | --- |
| Product | **AgencyOS** — hybrid human CRM/PM + AI workforce |
| Conflict rule | Paul’s addendum wins over Blitzy body / PRD |
| Horizon | PRD **Phase 1** human surface + **full** AI workforce; Phase 2/3 deferred |
| PM agent | Orchestrates only (decompose, delegate, monitor, unblock, tie-break) |
| Teammates | **Execute** (research, code, email, scaffolds) |
| Policy gates | Client-facing + money → human **admin / agent-operator** approve |
| Data | **MongoDB only** (app + memory + vectors) |
| App shape | **Mastra-in-Next** monolith |
| Auth | Auth.js; 3 roles now, expandable toward PRD roles |
| Tenancy | `tenantId` on documents; **one tenant** in practice |
| Task SoR | Mongo; Linear/Monday mirror **status + assignee**; GitHub = code/PRs |
| Agents | Seed **10** + dynamic spawn **cap 10**/project |
| Code | Agents open **branches/PRs** on client repos; **humans merge** |
| Nurture | Prospector/Nurture **in v1** |
| Money kickoff | **Stripe deposits**; e-sign deferred |
| Deploy | Node 20+ + Atlas; host unspecified |
| Quality | TDD; lint/typecheck/test/build gates per slice |

## Status legend

`todo` · `in_progress` · `blocked` · `done`

---

## Slice A — Foundation

**Status:** `done`

- [x] Next.js 15 App Router + TypeScript + Tailwind v4
- [x] shadcn/ui init (`components.json` + Button; Tailwind v4)
- [x] Mastra (`@mastra/core`) stub wired in `src/mastra` (empty agents/tools/workflows; `@mastra/rag` deferred)
- [x] MongoDB singleton + Mongoose; `tenantId` on session/data path
- [x] Auth.js v5 skeleton: `admin`, `agent-operator`, `client`
- [x] `.env.example`, README stub, `docs/architecture.md` stub
- [x] Test harness (unit) green on empty smoke

**Exit:** app boots, auth session works, Mongo connects, CI scripts exist.

Note: Ticket 01 auth shell + Slice A leftovers (Mastra stub + shadcn Button). `@mastra/rag` deferred until Slice G.

---

## Slice B — Clients / Projects / Tasks + audit

**Status:** `done`

- [x] Models: Client, Project, Task, AgentActionLog (Conversation later)
- [x] Zod contracts + Client/Project/Task APIs (RBAC)
- [x] Dashboard clients/projects + task board UI
- [x] Correlation IDs on Task mutations (`x-correlation-id` → AgentActionLog)
- [x] Unit + API handler tests for Client/Project/Task + RBAC denial + audit writes

**Exit:** operator can CRUD clients/projects/tasks; actions auditable.

Note: Tickets 02–04 shipped Client → Project → Task board with action audit.

---

## Slice C — Project Manager agent + tool bus

**Status:** `done`

- [x] `project-manager` agent: orchestrate-only instructions + list/create Task tools
- [x] Mongo tools (listTasks/createTask) with Zod schemas
- [x] Every tool call → AgentActionLog
- [x] Streaming chat route `api/agents/[name]/chat`
- [x] AgentChat UI (operator) at `/dashboard/agents/project-manager`

**Exit:** PM can read/write domain state via tools; no silent tool use.

Note: Ticket 05 — list/create Task tools + streaming chat; full CRUD/retries deferred.

---

## Slice D — GitHub link + PR workflow

**Status:** `done`

- [x] GitHub tools: branch + open PR from Task (real adapter since 2026-12-10; needs `AGENCYOS_GITHUB_TOKEN`)
- [x] Project ↔ repo binding in Mongo (`githubRepo`)
- [x] Policy: agents may PR; merge left to humans / branch protection (ADR-0004; no merge API)
- [x] Integration tests with a scripted GitHub API

**Exit:** teammate (or PM-assisted flow) opens a PR on a linked repo from a task.

---

## Slice E — Linear + Monday sync

**Status:** `done`

- [x] Linear outbound sync: AgencyOS task → Linear (create/update) (ticket 07)
- [x] Linear inbound handler: status/assignee → Mongo, with a sync log at `/api/sync-logs` (ticket 07)
- [x] Monday outbound sync: AgencyOS task → Monday (create/update) (ticket 08)
- [x] Monday inbound webhook: status/assignee → Mongo (ticket 08)
- [x] Scope/description edits from Monday ignored/parked with sync log (ticket 08)
- [x] Monday sync conflict log + operator visibility (`/api/monday-sync-logs`)
- [x] Tests for Monday mapping + conflict rules (ticket 08)

**Exit:** status/assignee round-trip; scope remains AgencyOS-owned.

Note: Tickets 07 and 08 shipped both mirrors against in-memory tracker clients. Since 2026-12-10 both use real adapters, and the inbound routes verify signed Linear and Monday.com webhooks (`docs/webhook-safety.md`). The round-trip is still proved in tests only; no live tracker has been connected.

---

## Slice F — Seed roster + policy gates + spawn

**Status:** `done`

- [x] Seed agents: tech-lead, design, research, frontend, backend, qa, prospector, nurture, onboarding (+ PM from C) (ticket 10)
- [x] Per-agent tool scopes + safety rules (ticket 10)
- [x] Policy-gate service: client email, SOW send, invoice/deposit → approve queue (ticket 09)
- [x] Dynamic spawn tool with **cap 10**/project + justification in action log (ticket 10)
- [x] Operator UI: approve/deny gated actions (ticket 09)

**Exit:** full seed roster runnable; gated actions block until approved; spawn enforced.

---

## Slice G — Agency skills + Exa/Resend + client pipeline

**Status:** `in_progress`

- [x] Tools: `createProjectBrief`, `generateSOW`, `buildMVPScaffold` (ticket 11)
- [x] Workflow: `client-pipeline` with lead-score branching (ticket 12). Since 2026-11-04 also a durable Mastra workflow that suspends at the approval and records a dry-run receipt
- [ ] Workflow: `agency-delivery`. Not built. Brief → SOW → scaffold run as service calls, not as a registered workflow
- [x] Exa search tools (ticket 13); Resend email tools remain with policy-gate queue (ticket 09/12)
- [x] Persist brief/SOW/scaffold on Project; show on project detail (ticket 11; SOW send policy-gated)
- [x] RAG ingest/query for Research with source attribution (ticket 13). Since 2026-12-10 embeddings come from OpenAI (`text-embedding-3-small` by default) and documents are stored in MongoDB
- [x] Integration tests for the pipeline: opt-in suites in `src/integration/` that need a MongoDB replica set
- [ ] Integration tests for the delivery path

**Exit:** demo path lead → qualify → nurture → onboard → brief → SOW → scaffold with logs.

---

## Slice H — Client portal + Phase 1 human surfaces

**Status:** `in_progress`

- [x] `(portal)` routes: status + the SOWs sent to the Client (client role) (ticket 14; approvals later). Since 2026-12-19 the portal shows no other artifact and no Spend (`.scratch/private-beta/issues/12-the-client-portal-before-clients-are-invited.md`)
- [x] Design review: asset URL, annotate, client approve/reject (ticket 15)
- [x] Budget guardrails (80/100/120% alerts) on Project
- [x] Change requests + UAT checklist (ticket 17)
- [ ] Expand permission map toward PRD roles (without Auth0 yet)
- [x] Tests for portal RBAC and for the review, change-request and UAT decisions
- [x] Store design reviews, change requests and UAT checklists in MongoDB (2026-12-10)
- [ ] Client sign-in for the portal outside local development

**Exit:** client can review/approve; agency sees budget burn; CR/UAT paths work without e-sign.

---

## Slice I — Figma + Slack + Stripe

**Status:** `done`

- [x] Figma integration for design review
- [x] Slack notifications for gates, sync failures, budget alerts (ticket 19)
- [x] Stripe Checkout deposits; invoice hooks as Phase 1 allows
- [x] Policy gates on money movements
- [x] Webhook verification + tests

**Exit:** Phase 1 “essential” human integrations complete atop Paul-first set.

Note: Built against stand-ins first. Since 2026-12-10 Figma, Slack and Stripe use real adapters and the Stripe webhook verifies real signatures. [What ships](ship-checklist.md#what-ships) says which of them are connected on the beta.

---

## Slice J — Harden

**Status:** `done`

- [x] Unit/integration/smoke coverage for critical workflows
- [x] Retries/timeouts/circuit breakers audited on all external APIs
- [x] Observability: correlation IDs end-to-end; runbooks
- [x] `docs/architecture.md`, `docs/workflows.md`, and `docs/runbooks.md` complete
- [x] Seed and demo scenarios (test-only since 2026-12-10: `npm run test:scenarios`)
- [x] `lint` / `typecheck` / `test` / `build` all green

**Exit:** Definition of Done from build-prompt met for the locked spine.

---

## Slice K — Private-beta hardening

**Status:** `in_progress`

Work added after the original board, October to December 2026. Each item names the document that records what was and was not verified.

- [x] Operator sign-in by allowlisted GitHub account ID; seed passwords limited to local development (`docs/private-beta-auth.md`)
- [x] Accessible dark-default theme with a light mode that persists
- [x] Durable client pipeline with dry-run approvals, accepted on a protected Preview with fictional contacts (`docs/v1-release-readiness.md`)
- [x] Linear, Monday and Stripe webhook routes switched off in every runtime (2026-11-14), then rebuilt with signature checks over the raw body and an event ledger (2026-12-10, `docs/webhook-safety.md`)
- [x] Bounded agent run: one fictional Task and one brief through OpenAI, off by default, rejected in production (`docs/openai-bounded-provider.md`)
- [ ] First live bounded agent run. The path has only run against intercepted HTTP
- [x] Operator pilot: one lead, score, draft and approval with no sends, in its own database, off by default (`docs/operator-pilot.md`)
- [x] Optional AI draft suggestions in the pilot. One live suggestion recorded on 2026-12-06
- [x] CI runs lint, typecheck, tests and build on every push: on CircleCI since 2026-12-15 (`.circleci/config.yml`, pull requests #45 and #46), with MongoDB 7.0.50 because MongoDB 8.0 cannot start on CircleCI's hosts. GitHub Actions keeps only CodeQL
- [x] Stop stand-in effects from reading as real. Every stand-in is replaced by a real adapter that stays off until configured, and a guard test keeps stand-ins out of runtime code. The approval queue shows what really happened, and gates approved under the stand-ins are shown as recorded without a provider reference, never as sent (ADR-0010, `docs/integrations.md`)
- [ ] First live call for each outside service, starting with its connection test, then the live checks listed per service in `docs/integrations.md`. Start with the services already on for the beta ([What ships](ship-checklist.md#what-ships))
- [x] Public health check and a hosted operations runbook: logs, rollback, stopping access, after an incident (2026-12-14, `docs/runbooks.md`)
- [x] Sign-in and access audit: every route, Server Action and page pinned to its rule; safe response headers (2026-12-14, `docs/private-beta-auth.md`)
- [x] Backup and restore tool with a rehearsed restore, the smallest database role, and a secrets scan of the whole history (2026-12-14, `docs/data-safety.md`)
- [x] Release checks that run locally: the production build over HTTP, the interface's accessibility, and the acceptance list in a browser (2026-12-14)
- [x] An audit entry for every Client and Project write an operator makes, taken back if the entry cannot be written, and a page that lists the audit log (2026-12-14)
- [x] Database roles proven with access control on: `npm run check:db-roles` (2026-12-14, `docs/data-safety.md`)
- [x] Accessibility pass: 63 page states in both themes at a desktop and a phone size with no WCAG A or AA problem, and the acceptance list passing in a browser (2026-12-14, `docs/accessibility-check.md`)
- [x] Error pages of AgencyOS's own, and failure messages that say what happened in agent chat and the Project forms (2026-12-14)
- [x] A form whose save fails keeps what was typed (2026-12-15, pull request #43)
- [x] Tickets for the smaller faults the readiness work found, each checked against the code (2026-12-14, `.scratch/private-beta`)
- [ ] The owner's steps in `docs/ship-checklist.md`. Done: the one Vercel project (2026-12-14, pull request #47), the beta's own database and user (2026-12-15), the ten-minute check with its earlier steps and the first backup and restore rehearsal (2026-12-17). Left: the ten-minute check's December 19 steps, with one test-mode Deposit and the seven-day sign-in check; the release record; and unlocking GitHub Actions for CodeQL, which is on hold

**Exit:** the goal and acceptance list in `docs/release-v1.md`, with its blockers closed.

---

## Risks

| Risk | Mitigation |
| --- | --- |
| Phase 1 human scope + full AI org is large | Ship A→G before expanding H; keep Phase 2/3 out |
| Mongo-only multi-tenant later | `tenantId` everywhere; revisit RLS-class isolation if needed |
| Dual tracker sync conflicts | Narrow bidirectional fields; log rejects |
| Agent cost / spawn sprawl | Cap 10; action-log justification; policy gates |
| PRD e-sign gap | Stripe deposits; document manual sign process in runbook |

## Progress log

| Date | Note |
| --- | --- |
| 2026-08-11 | Plan created from grill-with-docs; decisions in CONTEXT.md + ADR-0001…0005 |
| 2026-08-11 | Ticket 01: Auth shell + tenant dashboard shipped (tests/lint/typecheck/build green) |
| 2026-08-11 | Ticket 03: Project under Client (timeline + budget) shipped; 36 tests green |
| 2026-08-11 | Ticket 04: Tasks + AgentActionLog audit; Slice B done; 43 tests green |
| 2026-08-11 | Ticket 08: Monday status/assignee mirror + sync logs; Slice E in progress |
| 2026-08-11 | Ticket 09: Policy gate queue (pending/approve/deny + demo effect); Slice F in progress |
| 2026-08-11 | Ticket 10: Seed roster teammates + spawnTeammate cap 10; Slice F done |
| 2026-10-29 | Allowlisted GitHub sign-in replaces seed passwords outside local development (PR #26); lead contact email fix (PR #24) |
| 2026-11-04 | Durable Mastra client pipeline with dry-run approvals |
| 2026-11-08 | Bounded agent run and OpenAI provider added, off by default, offline tests only |
| 2026-11-14 | Linear, Monday and Stripe webhook routes switched off |
| 2026-11-29 | Protected Preview acceptance recorded in `docs/v1-release-readiness.md`; accessible theme merged (PR #25) |
| 2026-12-01 | Integrated release candidate merged to `main` (PR #32) |
| 2026-12-03 | Operator pilot reaches `main` (PRs #33, #34) |
| 2026-12-05 | AI draft suggestions and pilot follow-ups merged (PRs #35, #36) |
| 2026-12-06 | First live AI draft suggestion on the pilot Preview; agent-run brief schema fix (PR #37) |
| 2026-12-10 | Board reconciled with the code: Slice E closed, Slice K added, stand-ins listed. Dependencies patched, `npm audit` 37 → 2 |
| 2026-12-10 | Stand-ins replaced by real adapters that stay off until configured (ADR-0010); design reviews, change requests, UAT and the knowledge base moved to MongoDB; signed webhooks; Connections page. Verified against a local MongoDB 8.0.40 single-member replica set: 1,960 tests passed with the opt-in MongoDB tests on (3 phase-driven restart tests skipped in that run); the agent-run and workflow engine restart scenarios, which kill a worker and restart MongoDB, passed when run by phase earlier the same day. No live provider call yet |
| 2026-12-10 | Follow-up pull request 39: fixes from the bot reviews of pull request 38, from its final review (both major findings and fourteen of its fifteen minor ones; the fifteenth, the knowledge base ranking only the 1,000 most recent documents, is documented as a limit) and from Copilot's second review. The bot-review fixes cover Monday.com read retries, Checkout deadlines taken from Stripe, the repository's default branch for agent pull requests and the largest Deposit Stripe charges. Approving a Deposit is refused before Stripe is called when the Deposit request cannot be stored or the Stripe webhook is not set up, delayed payments show as processing and then paid or failed, and paying Clients return to public `/pay` pages. A SOW send stores and shows exactly what approval will email, and a refused request shows its reason on the Project page. Monday.com assignee changes no longer depend on the status label, Linear echoes and deleted issues are handled, Task saves no longer wait on the trackers, and a change from one tracker is mirrored to the other. The GitHub adapter opens one pull request per Task: it looks the pull request up first and refuses after a merge or after a person closed one, creating nothing. The Research agent's knowledge base documents are kept apart from operators', and the Project Manager agent is told that Task fields are data, never instructions. A payment Stripe confirms after a failure is recorded as paid, and tracker mirrors start at once beside the response, so a client that hung up cannot strand them. CI now runs the MongoDB suites on a MongoDB 8.0 replica set. A last independent review of the pull request found no blocker or major issue; its six minor findings are fixed. Copilot's two reviews of the pull request were each checked against the code: four more minor fixes landed (a tracker's change is still mirrored to the other tracker when a storage call fails after it is saved; one pull request per Task whatever branch it targets; a SOW snapshot only AgencyOS can write), and five findings that need a design change became tickets 30 to 34 under `.scratch/real-integrations/issues/`. Tickets 30 and 32 have landed: pushes of one Task to one tracker go one at a time, in the order the Task was saved, and Linear's echo of an AgencyOS reassignment is recognised from the match the push saved, without calling Linear. Ticket 33 has landed too: a Checkout Session AgencyOS could not record is expired at once when no Deposit request holds it. Tickets 31 and 34 are to do before the trackers are switched on, and ticket 35 (recognising a tracker's report of AgencyOS's own push) is new. No adapter has made a live call yet |
| 2026-12-12 | Pull request 39 merged (`e0ee0cc`). After it, on the branch: CodeQL code scanning, and ticket 31: a tracker status AgencyOS has no equivalent for (Monday.com's Stuck, a canceled Linear issue) stays when another field is mirrored, and every write that changes a Task's status is counted, so the change still reaches both trackers. Ticket 31 is reviewed and stress-checked; two narrow races its last stress check found wait on ticket 35's version check. Ticket 35's design is chosen (option 2, by the tracker record's version). Ticket 34, a one-time read-only query for the knowledge base, is still to do |
| 2026-12-14 | Pull request 40 merged (`cef92a2`): the private-beta readiness work (health check and hosted runbook, access audit and response headers, backup tool and rehearsal, the browser accessibility check and its fixes, the smoke test, the production build check, agent chat refusing at once without a model key, the ship checklist). After it, on the branch: audit entries for Client and Project writes and the audit log page; the database role check; the end of the accessibility pass (63 page states clean, smoke test 42 of 42); AgencyOS's own error pages; clearer failure messages; and the follow-up tickets in `.scratch/private-beta` |
| 2026-12-15 | On `main`: CI moved to CircleCI and the GitHub Actions verify workflows were removed (PRs #45, #46); forms keep what was typed when a save fails (PR #43); audit entries for Client and Project creation and a first audit log page (PR #44); the chosen beta Vercel project recorded (PR #47). The follow-up branch then took in `main`: the services write every Client and Project entry, so creation leaves one entry, not two, and one audit log page remains, 50 to a page with `main`'s plain-words names |
| 2026-12-15 | Pull request 48 merged (`9e742f1`): an audit entry for every Client and Project write, written once by the services and taken back if it cannot be written; one paged audit log page with #44's plain-words names; the database role check; AgencyOS's own error pages and clearer failure messages; the end of the accessibility pass (63 page states clean, smoke test 42 of 42); and the follow-up tickets in `.scratch/private-beta`. It took in #43 to #47 first, keeping one audit entry per write |
