import { randomUUID } from "node:crypto";
import type { EmbeddingClient } from "./embeddings";
import {
  embeddingTextOf,
  excerptOf,
  rankKnowledge,
  type KnowledgeBase,
  type KnowledgeDocument,
} from "./knowledge-base";
import {
  ingestDocumentInputSchema,
  queryKnowledgeInputSchema,
} from "./schemas";

/**
 * Test-only. Keeps documents in the given array, which several instances can
 * share to stand for one database. Runtime code must never import this file.
 */
export const createInMemoryKnowledgeBase = (
  embeddings: EmbeddingClient,
  documents: KnowledgeDocument[] = [],
): KnowledgeBase => ({
  ingest: async (tenantId, input) => {
    const parsed = ingestDocumentInputSchema.parse(input);
    const embedding = await embeddings.embed(embeddingTextOf(parsed));
    const now = new Date().toISOString();
    const index = documents.findIndex(
      (doc) => doc.tenantId === tenantId && doc.sourceId === parsed.sourceId,
    );
    const existing = documents[index];
    const doc: KnowledgeDocument = {
      id: existing?.id ?? randomUUID(),
      tenantId,
      sourceId: parsed.sourceId,
      title: parsed.title,
      text: parsed.text,
      url: parsed.url,
      embedding,
      embeddingModel: embeddings.model,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };
    if (existing) {
      documents[index] = doc;
    } else {
      documents.push(doc);
    }
    return doc;
  },
  query: async (tenantId, input) => {
    const parsed = queryKnowledgeInputSchema.parse(input);
    const queryEmbedding = await embeddings.embed(parsed.query);
    return rankKnowledge(
      queryEmbedding,
      documents
        .filter(
          (doc) =>
            doc.tenantId === tenantId &&
            doc.embeddingModel === embeddings.model,
        )
        .map((doc) => ({ ...doc, excerpt: excerptOf(doc.text) })),
      parsed.limit,
    );
  },
});
