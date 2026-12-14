# 12 — Knowledge base: OpenAI embeddings and MongoDB

**What to build:** The knowledge base stores documents in MongoDB and embeds them with OpenAI instead of a hash function (ADR-0001).

**Blocked by:** 04 — Exa adapter

**Status:** done (pull request #38, merged December 10)

**Owns:** `src/lib/rag/` (all files), and the hash-embedding and in-memory knowledge base import lines in `src/mastra/agents/teammates.test.ts` and `src/mastra/tools/search-tools.test.ts`.

- `EmbeddingClient` gains `model`. `openai-embedding-client.ts` calls the embeddings endpoint with `AGENCYOS_EMBEDDING_MODEL` or `text-embedding-3-small`, using the `openai` integration. Bound the input to what the model accepts.
- The hash embedding and the in-memory knowledge base move to `*.fake.ts`.
- `mongoose-knowledge-base.ts`: ingesting an existing `sourceId` for the Tenant replaces that document. Each document stores its embedding and the model that produced it. A query embeds the question, ranks the Tenant's documents from the same model by true cosine similarity in the application, and returns the top `limit`. Bound how many documents one query scans and say so in a comment.
- `getKnowledgeBase()` stays synchronous; the returned object connects to MongoDB on first use and raises the not-connected error for `openai` when the key is missing.
- `rag-api.ts` answers 503 with the not-connected message instead of a 500.
- `verifyOpenAiConnection` makes one read-only call.

- [ ] The embeddings request matches the official documentation; the key never appears in an error
- [ ] Documents embedded with another model are never compared with the query
- [ ] Contract tests run against the in-memory fake always and MongoDB behind `MONGODB_TEST_URI`
- [ ] No non-test file imports a fake
- [ ] Own tests, `npx tsc --noEmit` and `npx eslint` on the owned files pass
