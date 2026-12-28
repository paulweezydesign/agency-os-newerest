# AgencyOS

Hybrid agency CRM/PM with an internal AI agent workforce (Mastra-in-Next + MongoDB).

## Where it stands

A private, single-tenant beta. The operator side sits behind allowlisted GitHub sign-in and stores its records in MongoDB, including design reviews, change requests, UAT checklists and the knowledge base. Each outside service (Resend email, Stripe deposits, Slack, GitHub, Linear, Monday.com, Figma, Exa search, and an AI model through OpenAI or Vercel AI Gateway) has a real adapter that stays disconnected until its server environment variables are set. A requested action that needs a disconnected service fails with a message that names the missing variables, and nothing is sent, charged or opened. Which services are on for the beta is in [What ships](docs/ship-checklist.md#what-ships). [Connecting outside services](docs/integrations.md) says how to switch each one on, and `docs/plan.md` lists what is built and what is still open. What is left before the beta goes live, and the steps only the owner can do, are in [the ship checklist](docs/ship-checklist.md).

## Setup

```bash
cp .env.example .env.local
# In .env.local: replace AUTH_SECRET, and set AGENCYOS_ENABLE_DEMO_AUTH=true
# to use the seed accounts below. Then:
npm ci
npm run db:up
npm run dev
```

The full local setup — the transaction-capable MongoDB, the worker process, and how the MongoDB test suites run — is in [Local development](docs/local-development.md).

Seed sign-in accounts, offered only when `npm run dev` runs with `AGENCYOS_ENABLE_DEMO_AUTH=true`:

- `admin@agencyos.local` / `admin-dev`
- `operator@agencyos.local` / `operator-dev`
- `client@agencyos.local` / `client-dev` (client portal)

Without that setting the sign-in page offers GitHub only, and it needs the OAuth settings in [private-beta sign-in](docs/private-beta-auth.md). Deployed builds never accept the seed passwords, and do not contain them.

## Scripts

- `npm run dev` — Next.js dev server
- `npm run dev:worker` — the worker process beside it ([The worker](docs/worker.md))
- `npm run db:up` / `db:down` / `db:check` — local MongoDB as a single-member replica set (Docker), and the check that it accepts a transaction
- `npm run worker:build` — bundle the worker for its own deployment
- `npm run worker:smoke` — run the built worker against a local MongoDB and finish one queued job
- `npm run check:lockfiles` — fail if a second package manager or a missing lockfile appears
- `npm run test` — Vitest unit/smoke tests
- `npm run typecheck` — TypeScript
- `npm run lint` — ESLint
- `npm run build` — lint, typecheck, tests, then the production build
- `npm run test:scenarios` — the lead → onboard, brief → SOW → scaffold and sample seed scenarios, as tests on in-memory repositories (nothing is written to MongoDB)
- `npm run test:access` — most of the tests that pin who may call each route, action and page, and `src/lib/http/security-headers.test.ts`, which pins the response headers' values. The full suite (`npm run test`) also runs the rest, such as the middleware's tests for writes from another origin and for the page policy's nonce

Release checks. Each needs a local MongoDB named by `MONGODB_TEST_URI`, uses a database of its own and removes it afterwards:

- `npm run prod:check -- --out <folder>` — builds the committed code in production mode and checks it over HTTP: signed out, with sessions it must refuse, and signed in ([what it checks](scripts/prod-check/README.md))
- `npm run ui:check -- --out <folder>` — the accessibility check of every page state in both themes, on a desktop and a phone viewport ([what it checks](scripts/ui-check/README.md)); `npm run ui:check:self-test` proves the check itself catches known defects
- `npm run ui:smoke -- --out <folder>` — the private beta's acceptance list on the real pages in a browser ([what it checks](scripts/ui-check/smoke/README.md))
- `npm run backup -- <command> <folder>` — back up, check, restore and verify one database ([Data safety](docs/data-safety.md)). Unlike the others it does not use `MONGODB_TEST_URI` and removes nothing: it reads the database from `AGENCYOS_BACKUP_SOURCE_URI` or `AGENCYOS_RESTORE_TARGET_URI`

One more release check starts a database of its own, with access control on, so it needs a MongoDB 8.0 `mongod` binary instead of `MONGODB_TEST_URI`:

- `npm run check:db-roles -- --mongod=<path to mongod> --out <folder>` — proves that the app, the operator pilot and the backup tool work with the smallest database roles, and that each role is refused everything else ([Prove the role](docs/data-safety.md#prove-the-role))

## Checks

- **CircleCI** (`.circleci/config.yml`) — on every push: `verify` (lockfile check, lint, typecheck, and the full test suite against a MongoDB 7.0 replica set), `build` (the production build on Node 22), `build-node24` (the production build on Node 24), `client` (apps/client's own lockfile-pinned install, typecheck and tests) and `worker` (the worker bundle, then a smoke test that runs it as its own process against MongoDB). CI uses MongoDB 7.0.50, not 8.0, because MongoDB 8.0 cannot start on the Linux kernel of CircleCI's hosts.
- **CodeQL** on GitHub Actions (`.github/workflows/codeql.yml`) — code scanning of the JavaScript and TypeScript code and of the workflow files, on pull requests and pushes to `main` and once a week. Alerts appear under the repository's Security tab, in Code scanning. It is the only workflow left on GitHub Actions, which is still locked for an account-level reason.

## Docs

- `CONTEXT.md` — domain glossary
- `docs/plan.md` — living implementation board
- `docs/architecture.md` — architecture notes
- `docs/local-development.md` — local setup: the database, both processes, the test suites
- `docs/worker.md` — the worker: job kinds, leases, retries, deploying it
- `docs/integrations.md` — connecting outside services: variables, scopes, webhooks, connection tests
- `docs/real-integrations-status.md` — the real-services work: what is done, what is left, what waits on the owner
- `docs/ship-checklist.md` — the private beta: where each release gate stands, the owner's steps in order, and the check to run on the hosted site
- `docs/private-beta-auth.md` — sign-in, who may call what, and the response headers
- `docs/data-safety.md` — backups and restore, the database user, secrets
- `docs/runbooks.md` — failures and what to do, and hosted operations: health check, logs, rollback, stopping access
- `docs/v1-release-readiness.md` — release evidence as of November 29
- `docs/operator-pilot.md` — the opt-in, no-send operator pilot
- `.scratch/agencyos-v1/issues/` — tickets

## Local durable workflow demonstration

See [the repeatable local demo](docs/local-workflow-demo.md) for `npm run demo:workflow`: isolated Mongo, existing local-demo sign-in, synthetic approval/denial and real Mastra resume, with browser and persisted evidence.

## OpenAI synthetic agent run

See [OpenAI provider setup](docs/openai-bounded-provider.md) to use your server-side API key with `gpt-6-astra` for the separate fictional Task-to-brief path. It is disabled by default, requires a Mongo replica set, and has no production or broad agent-chat integration.
