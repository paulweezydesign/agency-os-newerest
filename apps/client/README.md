# RAG Starter client

Expo app for Android and web, from the [Rag Starter](https://linear.app/paulweezydesignagency/document/rag-starter-8176f1d15687) plan. Routes live in `src/app`, screen bodies in `src/screens`, shared UI in `src/components`. It talks only to the Mastra agent server set in `EXPO_PUBLIC_AGENT_URL`.

This package is independent of the AgencyOS app at the repository root: install and run it from this folder.

```sh
cd apps/client
npm install
cp .env.example .env.local
npm run web       # or: npm run android
npm run typecheck
npm test
```
