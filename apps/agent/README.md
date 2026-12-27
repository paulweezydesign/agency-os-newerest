# RAG Starter agent server

The Mastra server behind the knowledge base client. Mastra serves the agents and their routes under `/api`; the client's domain data — documents, versions, Knowledge, prompts, skills, workflows, evals, settings — is served by the custom routes at the root of the same server.

```sh
cd apps/agent
npm install
cp .env.example .env   # add MONGODB_URI and OPENAI_API_KEY when you have them
npm run dev            # mastra dev, port 4111
npm run typecheck
npm test
```

- **Without MONGODB_URI** the domain store stays in memory, seeded with realistic records. With it, every record persists to the `rag_starter_records` collection, and agent memory and Mastra storage use MongoDB as well.
- **Without OPENAI_API_KEY** every route works, and a chat request answers with a clear error instead of calling a model.
- Uploaded originals are stored on disk (`UPLOADS_DIR`, or the system temp directory) and served from `/files/:id`. A bucket with short-lived signed links replaces that later.
