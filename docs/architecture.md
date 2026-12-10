# Architecture

## Shape

AgencyOS is a **Next.js 15 App Router monolith** hosting Auth.js, MongoDB/Mongoose, and Mastra-ready agent seams in one deployable unit. See ADR-0002.

## Auth + portal

Auth.js v5 with roles `admin`, `agent-operator`, and `client`. Operators sign in with GitHub OAuth and are authorized by allowlisted numeric account ID. The allowlist is rechecked on every session read and in middleware, so the role stored in the token is never trusted on its own. A Credentials provider for the seed accounts is registered only in local development with `AGENCYOS_ENABLE_DEMO_AUTH=true`. See `docs/private-beta-auth.md`.

Operators use `getSessionContext` + `resolveDashboardAccess` for `/dashboard`. Clients use `resolvePortalAccess` for `/portal` (seed `clientId` binding). The only client identity is the seed account, so the portal has no sign-in outside local development yet. Middleware redirects mismatched roles.

## Data

MongoDB is the primary store (ADR-0001). `connectMongo` is a Next-safe singleton. Documents carry `tenantId`; v1 runs one tenant in practice. The operator pilot keeps its leads in a separate `agencyos_pilot_*` database.

Not everything is persisted yet. Design reviews, change requests, UAT checklists and the Research knowledge base use in-memory repositories, so they do not survive a restart and are not shared between server instances. Every external client (Resend, Slack, Stripe, GitHub, Linear, Monday, Figma, Exa) is an in-memory stand-in: nothing is sent, charged, opened or fetched. `docs/plan.md` keeps the current list.

## Domain modules (`src/lib`)

| Area | Responsibility |
| --- | --- |
| `clients` / `client-pipeline` | Tenant Client CRUD + lead-score branching (prospect → qualify → nurture/onboard) with gated Resend |
| `projects` / `tasks` / `agent-action-logs` | Engagement SoR, task board, correlation-id audit trail |
| `project-artifacts` | Brief → SOW → MVP scaffold; SOW send is policy-gated |
| `policy-gates` | Human approve/deny for client email, SOW send, invoice/deposit |
| `linear` / `monday-sync` | Tracker mirrors (AgencyOS tasks remain SoR) |
| `github` | Repo bind + agent open-PR (no merge) |
| `exa` / `rag` | Research search + ingest/query tools |
| `design-reviews` / `figma` | Asset URL and/or Figma deep-link; portal annotate/approve/reject |
| `change-requests` / `uat` | CR impact + dual approve; UAT checklist sign-off (no e-sign) |
| `slack` / `stripe` / `email` | Ops notifications, Checkout deposits + webhook, Resend |
| `http/with-retry` | Shared timeout + exponential backoff for external calls |
| `webhooks` | Guard that keeps the Linear, Monday and Stripe webhook routes at 503 until a verified receiver exists |
| `agent-runs` | Bounded fictional Task → brief run through OpenAI; off by default, needs a MongoDB replica set (ADR-0008) |
| `operator-pilot` | Opt-in, no-send lead pilot for one operator, with optional AI draft suggestions (ADR-0009) |
| `demo` | Seed + demo path runners (`npm run seed` / `npm run demo`) |

## UI surfaces

- `/dashboard` — agency operators (clients, projects, tasks, artifacts, design reviews)
- `/dashboard/policy-gates` — approval queue for client-facing and money actions
- `/dashboard/agents` — chat with the Project Manager and the seed teammates
- `/dashboard/operator-pilot` — the opt-in pilot; returns not found unless enabled
- `/portal` — client status, artifacts, design review decisions
- `/api/*` — thin route handlers calling `*-api.ts` handlers with RBAC

## ADRs

See `docs/adr/` (Mongo SoR, Mastra-in-monolith, tracker sync, agent PR not merge, defer e-sign / Stripe deposits, Figma deep-link, external API retries, bounded synthetic agent execution, operator-requested draft suggestions).
