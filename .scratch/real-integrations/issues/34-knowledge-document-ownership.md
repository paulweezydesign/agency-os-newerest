# 34 — Record who ingested a knowledge document

**What to build:** Decide whether knowledge document ownership should be stored instead of read from the `research:` sourceId prefix. Found by Copilot on pull request 39 (thread 4879846510) and confirmed by an independent verifier; left open for the owner because it is a security finding.

**Blocked by:** none

**Status:** ready-for-human

**The gap.** Ownership is the `research:` prefix alone. A document an operator ingested under a sourceId starting with `research:` before pull request 39 counts as the Research agent's afterwards: the agent can replace it, and `POST /api/rag/ingest` refuses to update it. Such a document can only exist if all of these held: `OPENAI_API_KEY` was set in Production, and someone posted to the ingest route by hand (no page calls it) with that prefix, between 10 December 2026 19:11 UTC (when the knowledge base first persisted) and the deploy of pull request 39. On main the agent could already replace any operator document, so the pull request narrows the exposure overall.

**For a person, once, before or after the deploy:** check Production MongoDB for such documents. Expected result: none.

```
db.knowledgedocuments.find({ sourceId: /^research:/ }, { tenantId: 1, sourceId: 1, title: 1, updatedAt: 1 })
```

If any exist that an operator wrote, ingest each again through the route under a sourceId without the prefix, then delete the old record in MongoDB (there is no delete route).

**If a hard guarantee is wanted:** add `ingestedBy: "operator" | "research"` to the knowledge document and the `KnowledgeBase.ingest` port. The agent's tool then refuses to replace a document not marked `research`, and the route refuses only documents marked `research`. That touches the model, both adapters, the contract suite, both callers and their tests, and needs a rule for documents stored before the field existed (treat them as operator-owned).
