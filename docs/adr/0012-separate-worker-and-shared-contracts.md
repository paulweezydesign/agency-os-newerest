---
title: "A separately deployed worker and shared contracts"
---

Date: 2026-12-27

## Status

Accepted. Implements the v1 brief's deployment constraint — the control plane and the worker independently deployable, local development reproducible with a documented, transaction-capable MongoDB — and partially supersedes ADR-0002's "not a separate Mastra worker process yet".

## Context

ADR-0002 kept everything in one Next.js deployable and said to extract a worker only "if agent jobs starve the web tier." The v1 brief sets a harder rule before that: the control plane and worker must be independently deployable, and long-running agent work must not depend on a browser request staying open. Its maintenance section also fixes the shape: one TypeScript codebase, one package manager, and shared domain contracts so the web app, the workflow runtime and integrations cannot diverge.

## Decision

- **One codebase, one package manager.** npm, with the root lockfile and `apps/client`'s lockfile, both installed with `npm ci` in CI. `npm run check:lockfiles` fails the build if another package manager's lockfile appears.
- **Shared contracts.** Job kinds, payloads and results live in `src/contracts/worker-jobs.ts` as Zod schemas; the control plane and the worker both import them, so a queued job cannot drift from the code that runs it.
- **A MongoDB-backed queue.** `src/lib/worker-queue` (collection `workerjobs`) with atomic claims, leases and bounded retries. The queue is a document collection like the rest of the store (ADR-0001): it backs up with the database and needs no extra infrastructure.
- **A worker process.** `src/worker` polls the queue and deploys as its own image (`worker.Dockerfile`) needing only `MONGODB_URI`. Its bundle (`scripts/worker/build.mjs`) must not import the Next.js app or React, and lint enforces the boundary both ways. Mastra agents and the Vercel Workflow job kickoff stay where ADR-0002 put them; the worker is for job kinds that should not run inside a request.
- **Local development runs the same shape.** `npm run db:up` starts a single-member MongoDB 8.0 replica set via Docker, `npm run db:check` proves `MONGODB_URI` accepts a transaction, and `npm run dev:worker` runs the worker beside `npm run dev`.

## Consequences

- The worker deploys, scales and redeploys without touching the control plane, and a worker crash loses no job: its lease expires and another worker reclaims it.
- A new job kind is one contract entry, one handler and a test; TypeScript refuses a kind without a handler.
- The queue's documents join the backup and restore scope (`docs/data-safety.md`) and the store's retention rules.
- The trade-offs: one more process to operate, and a poll (default 1s) instead of a push. Both are acceptable at single-operator scale, and Trigger.dev remains the durable transport for the kickoff workflow.
