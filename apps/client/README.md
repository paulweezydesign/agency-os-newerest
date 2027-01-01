# RAG Starter client

Expo app for Android and web, from the [Rag Starter](https://linear.app/paulweezydesignagency/document/rag-starter-8176f1d15687) plan. Routes live in `src/app`, screen bodies in `src/screens`, shared UI in `src/components`. It talks only to the Mastra agent server set in `EXPO_PUBLIC_AGENT_URL`.

This package is independent of the AgencyOS app at the repository root: install and run it from this folder.

## Screens and data

All 14 screens are implemented: dashboard, chat, research list and run, library and document detail, Knowledge, prompts, skills, workflows, eval datasets, experiment and comparison, settings, and a shared version history screen at `/history/[kind]/[id]`.

Every screen reads and writes through `src/lib/data.ts`, which calls the Mastra agent server in `apps/agent` — `EXPO_PUBLIC_AGENT_URL` (localhost:4111 in development). The server serves the domain routes at its root and the chat agent under `/api`; run `npm run dev` inside `apps/agent` first. Chat replies stream from the real Mastra chat agent, so set `OPENAI_API_KEY` on the server to use them.

Shared UI lives in `src/components` (screen layout, primitives, split view, data table, record cards), hooks in `src/hooks` (screen data, chat streaming, uploads, versions), and pure logic with colocated tests in `src/lib`. The server's store and routes live in `apps/agent`, with its own tests.

```sh
cd apps/client
npm install
cp .env.example .env.local
npm run web       # or: npm run android
npm run typecheck
npm test
```
