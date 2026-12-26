# RAG Starter client

Expo app for Android and web, from the [Rag Starter](https://linear.app/paulweezydesignagency/document/rag-starter-8176f1d15687) plan. Routes live in `src/app`, screen bodies in `src/screens`, shared UI in `src/components`. It talks only to the Mastra agent server set in `EXPO_PUBLIC_AGENT_URL`.

This package is independent of the AgencyOS app at the repository root: install and run it from this folder.

## Screens and data

All 14 screens are implemented: dashboard, chat, research list and run, library and document detail, Knowledge, prompts, skills, workflows, eval datasets, experiment and comparison, settings, and a shared version history screen at `/history/[kind]/[id]`.

The agent server does not exist in this repository yet, so `src/lib/data.ts` serves the plan's domain model from an in-memory store with realistic records (`src/data/sample-data.ts`). Screens call that module only — never the sample data directly — so swapping in `mastraClient` calls later means changing one file. Saves, dated versions, rollbacks, uploads, research steps, chat streaming and experiment comparison all work against that store for the current session.

Shared UI lives in `src/components` (screen layout, primitives, split view, data table, record cards), hooks in `src/hooks` (screen data, chat streaming, uploads, versions), and pure logic with colocated tests in `src/lib`.

```sh
cd apps/client
npm install
cp .env.example .env.local
npm run web       # or: npm run android
npm run typecheck
npm test
```
