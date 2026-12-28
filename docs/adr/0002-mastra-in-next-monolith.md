---
title: "Mastra-in-Next monolith for v1"
---

We run AgencyOS as a **Next.js 15 App Router monolith** hosting Mastra agents/workflows and API routes, sharing MongoDB — not a NestJS API + Next split (PRD) and not a separate Mastra worker process yet. Goal is one deployable unit for the hybrid human UI + agent workforce; extract a worker if agent jobs starve the web tier.

> **2026-12-27:** the "not a separate worker process yet" part is superseded by [ADR-0012](0012-separate-worker-and-shared-contracts.md) — a worker for queued job kinds now deploys separately. Mastra agents and the job kickoff stay in the Next.js app as described here.
