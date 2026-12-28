---
title: "Local development"
---

## One-time setup

- **Node 24** — `.nvmrc` has the exact version CI builds with — and **npm 10+**. npm is the only package manager: `npm run check:lockfiles` (in CI on every push) fails if a yarn, pnpm or bun lockfile ever appears.
- **Docker**, for the local MongoDB. A coding sandbox without Docker can run `.agents/setup-env.sh`, which installs a system `mongod` as a single-member replica set instead; either way `npm run db:check` proves the database before the app uses it.

```bash
cp .env.example .env.local   # then replace AUTH_SECRET, see below
npm ci
npm run db:up
npm run db:check
npm run dev
```

## MongoDB with transactions

`npm run db:up` starts a **single-member replica set** (MongoDB 8.0.40, `compose.yaml`), because the app's writes — agent runs, the job kickoff, Mastra's storage, the worker queue — use transactions, and a standalone `mongod` refuses them. The member's host is `127.0.0.1:27017`, so local connection strings carry `?directConnection=true`; the `.env.local` you copy is written that way.

- `npm run db:check` — connects to `MONGODB_URI`, refuses a standalone or a non-primary, and runs one insert inside a transaction.
- `npm run db:down` — stops it. The `mongo-data` volume is kept.
- CI starts the same single-member replica set for the MongoDB test suites (the `init-replica-set` command in `.circleci/config.yml`).

## The two processes

The control plane and the worker are separately deployable (ADR-0012) and share only MongoDB and the TypeScript contracts in `src/contracts`:

- `npm run dev` — the Next.js app.
- `npm run dev:worker` — bundles the worker and starts it with `.env.local` (Node's `--env-file-if-exists`).
- `docker compose --profile worker up --build` — runs the worker as its deployed image against the local database.

## Tests

`npm test` runs the unit suites without a database. The MongoDB suites are opt-in, the way CI runs them:

```bash
MONGODB_TEST_URI=mongodb://127.0.0.1:27017/agencyos_test?directConnection=true npm test
```

The URI must name a local database with `test` in its name; the suites refuse anything else.

`apps/client` keeps its own lockfile and suite:

```bash
npm ci --prefix apps/client && npm test --prefix apps/client
```
