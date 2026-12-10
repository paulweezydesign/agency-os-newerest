import { describe, expect, it } from "vitest";
import { cosineSimilarity } from "./embeddings";
import { createHashEmbeddingClient } from "./embeddings.fake";
import type { KnowledgeDocument } from "./knowledge-base";
import { createInMemoryKnowledgeBase } from "./knowledge-base.fake";
import { registerKnowledgeBaseContract } from "./testing/knowledge-base-contract";

describe("in-memory knowledge base", () => {
  const documents: KnowledgeDocument[] = [];
  let tenant = 0;
  registerKnowledgeBaseContract(
    (embeddings) => createInMemoryKnowledgeBase(embeddings, documents),
    { newTenantId: () => `tenant-${(tenant += 1)}` },
  );

  it("answers with attributed sources from the hash test embedding", async () => {
    const kb = createInMemoryKnowledgeBase(createHashEmbeddingClient());
    await kb.ingest("tenant-a", {
      sourceId: "doc-1",
      title: "Nurture playbook",
      text: "Nurture mid-score leads with a gated follow-up email sequence.",
    });
    await kb.ingest("tenant-a", {
      sourceId: "doc-2",
      title: "Onboarding checklist",
      text: "High-score leads skip nurture and enter onboarding immediately.",
    });

    const result = await kb.query("tenant-a", { query: "gated email sequence" });

    expect(result.sources[0]?.sourceId).toBe("doc-1");
    expect(result.answer).toMatch(/source/i);
  });
});

describe("cosineSimilarity", () => {
  it("divides by both lengths", () => {
    expect(cosineSimilarity([3, 4], [6, 8])).toBeCloseTo(1, 10);
    expect(cosineSimilarity([1, 0], [0, 5])).toBe(0);
    expect(cosineSimilarity([1, 0], [-2, 0])).toBeCloseTo(-1, 10);
  });

  it("is 0 when a vector has no length", () => {
    expect(cosineSimilarity([0, 0], [1, 1])).toBe(0);
  });
});
