---
title: "The worker"
---

The worker is the process that runs queued jobs outside a browser request. The Next.js app (the control plane) and the worker are **separately deployable** (ADR-0012): both bundle from this one TypeScript codebase, and what they share is explicit — the job contracts in `src/contracts/worker-jobs.ts`, the queue in `src/lib/worker-queue`, and MongoDB.

## How a job runs

1. The control plane (or the enqueue CLI) stores a job through the shared contract: kind, payload, tenant, attempts, and optionally a `dedupeKey` and a `runAfter`. Both sides check payloads and results against the same Zod schemas.
2. The worker polls `claimNext`, which atomically takes the oldest due job — a queued one past `runAfter`, or a running one whose lease expired with attempts left — and gives it a lease.
3. The handler for the kind runs with a heartbeat that renews the lease. Its result is checked against the contract and stored.
4. A handler error re-queues the job with backoff (5s doubling, capped at 5 minutes) until `maxAttempts`, then the job is `failed`.
5. A worker that dies mid-job leaves its lease to expire; another worker reclaims the job. A lease that expired on the last attempt is failed as abandoned.

No job state lives in the worker process: attempts, leases and outcomes are in MongoDB, so a restart loses nothing.

## Running it

- Locally: `npm run dev:worker` (bundle, then start with `.env.local`).
- The deployed image: `npm run worker:build && docker build -f worker.Dockerfile .` — it contains only the bundle and production dependencies installed from the committed lockfile.
- Against local MongoDB as the deployed image: `docker compose --profile worker up --build`.
- Health: `GET /healthz` answers 200 while the worker polls with a live database connection.
- Queue a job and wait for it:

```bash
node dist/worker/enqueue.mjs --kind diagnostics.echo --payload '{"message":"hi"}' --wait 30000
```

## Environment

| Variable | Default | Meaning |
| --- | --- | --- |
| `MONGODB_URI` | required | where the queue lives; the same database as the app |
| `AGENCYOS_WORKER_ID` | hostname-pid | identifies the lease holder in the logs |
| `AGENCYOS_WORKER_POLL_MS` | 1000 | how often to ask the queue for a job |
| `AGENCYOS_WORKER_LEASE_MS` | 300000 | how long one claim holds a job |
| `AGENCYOS_WORKER_HEALTH_PORT` | unset | port for `GET /healthz` |

The worker needs no Auth.js or integration secrets.

## Adding a job kind

1. Add the kind's payload and result schemas to `src/contracts/worker-jobs.ts` (the `workerJobRequestSchema` union and `workerJobResultSchemas`).
2. Add its handler in `src/worker/handlers.ts`; TypeScript refuses a kind without one.
3. Cover it in `src/worker/runner.test.ts`, and in `src/lib/worker-queue` if it needs repository behavior of its own.
4. Queue it from the control plane through `enqueueWorkerJob` — never by writing the `workerjobs` collection directly.

Lint fails the build if the worker imports the Next.js app or React, or if the control plane imports the worker's runtime, and `scripts/worker/build.mjs` fails if the bundle pulls either in.
