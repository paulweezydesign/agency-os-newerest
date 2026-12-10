import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { ZodError } from "zod";
import { EmbeddingClientError, type EmbeddingClient } from "../embeddings";
import { embeddingTextOf, type KnowledgeBase } from "../knowledge-base";
import type { IngestDocumentInput } from "../schemas";

/**
 * Test-only. An embedding client that answers from a table of exact texts, so
 * a test controls every vector. Unknown text is an error, never a guess.
 */
export const createTableEmbeddingClient = (
  model: string,
  vectors: ReadonlyMap<string, number[]>,
): EmbeddingClient & { calls: string[] } => {
  const calls: string[] = [];
  return {
    model,
    calls,
    embed: async (text) => {
      calls.push(text);
      const vector = vectors.get(text);
      if (!vector) {
        throw new Error(`No test vector for ${JSON.stringify(text)}`);
      }
      return [...vector];
    },
  };
};

const failingEmbeddingClient = (model: string): EmbeddingClient => ({
  model,
  embed: async () => {
    throw new EmbeddingClientError("OpenAI request failed (500)", {
      status: 500,
      outcome: "unknown",
    });
  },
});

const doc = (
  overrides: Partial<IngestDocumentInput> = {},
): IngestDocumentInput => ({
  sourceId: `source-${randomUUID()}`,
  title: "Nurture playbook",
  text: "Nurture mid-score leads with a gated follow-up email sequence.",
  url: "https://example.com/nurture",
  ...overrides,
});

const ISO_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

// Registers the cases every KnowledgeBase has to pass. Call it inside a
// describe block. createKnowledgeBase must return instances that share one
// store, as two servers share one database. newTenantId returns a Tenant that
// belongs to this run; the caller removes its records afterwards when the
// store is durable.
export const registerKnowledgeBaseContract = (
  createKnowledgeBase: (embeddings: EmbeddingClient) => KnowledgeBase,
  { newTenantId }: { newTenantId: () => string },
) => {
  const model = "test-model-a";

  it("stores a document with its embedding and model and returns it with attribution", async () => {
    const tenantId = newTenantId();
    const input = doc({ text: `${"x".repeat(300)} tail` });
    const embeddings = createTableEmbeddingClient(
      model,
      new Map([
        [embeddingTextOf(input), [0.6, 0.8]],
        ["nurture leads", [0.6, 0.8]],
      ]),
    );
    const kb = createKnowledgeBase(embeddings);

    const before = Date.now();
    const stored = await kb.ingest(tenantId, input);
    const after = Date.now();

    expect(stored).toEqual({
      id: expect.any(String),
      tenantId,
      sourceId: input.sourceId,
      title: input.title,
      text: input.text,
      url: input.url,
      embedding: [0.6, 0.8],
      embeddingModel: model,
      createdAt: expect.stringMatching(ISO_TIME),
      updatedAt: expect.stringMatching(ISO_TIME),
    });
    expect(Date.parse(stored.createdAt)).toBeGreaterThanOrEqual(before);
    expect(Date.parse(stored.createdAt)).toBeLessThanOrEqual(after);

    const result = await kb.query(tenantId, { query: "nurture leads" });

    expect(result.sources).toEqual([
      {
        sourceId: input.sourceId,
        title: input.title,
        url: input.url,
        score: expect.closeTo(1, 6),
        excerpt: input.text.slice(0, 240),
      },
    ]);
    expect(result.answer).toBe(
      `Based on 1 source(s): ${input.title}. ${input.text.slice(0, 240)}`,
    );
  });

  it("ranks by cosine similarity, not by vector length, and returns the top limit", async () => {
    const tenantId = newTenantId();
    const near = doc({ title: "Near" });
    const long = doc({ title: "Long" });
    const opposite = doc({ title: "Opposite" });
    const kb = createKnowledgeBase(
      createTableEmbeddingClient(
        model,
        new Map([
          // Cosine 0.994 with the query, dot product 0.9.
          [embeddingTextOf(near), [0.9, 0.1]],
          // Cosine 0.707, dot product 10: a dot product would rank it first.
          [embeddingTextOf(long), [10, 10]],
          [embeddingTextOf(opposite), [-1, 0]],
          ["question", [1, 0]],
        ]),
      ),
    );
    for (const input of [long, opposite, near]) {
      await kb.ingest(tenantId, input);
    }

    const result = await kb.query(tenantId, { query: "question", limit: 2 });

    expect(result.sources.map((source) => source.title)).toEqual([
      "Near",
      "Long",
    ]);
    expect(result.sources[0]?.score).toBeCloseTo(0.9 / Math.sqrt(0.82), 6);
    expect(result.sources[1]?.score).toBeCloseTo(Math.SQRT1_2, 6);
  });

  it("keeps each Tenant's documents to that Tenant", async () => {
    const tenantId = newTenantId();
    const input = doc({ title: "A only", text: "secret alpha knowledge" });
    const kb = createKnowledgeBase(
      createTableEmbeddingClient(
        model,
        new Map([
          [embeddingTextOf(input), [1, 0]],
          ["secret alpha knowledge", [1, 0]],
        ]),
      ),
    );
    await kb.ingest(tenantId, input);

    const result = await kb.query(newTenantId(), {
      query: "secret alpha knowledge",
    });

    expect(result).toEqual({
      answer: "No sources found for this query.",
      sources: [],
    });
  });

  it("replaces the Tenant's document when its sourceId is ingested again", async () => {
    const tenantId = newTenantId();
    const otherTenantId = newTenantId();
    const first = doc();
    const second = doc({
      sourceId: first.sourceId,
      title: "Nurture playbook v2",
      text: "Nurture leads for two weeks.",
      url: undefined,
    });
    const kb = createKnowledgeBase(
      createTableEmbeddingClient(
        model,
        new Map([
          [embeddingTextOf(first), [1, 0]],
          [embeddingTextOf(second), [0, 1]],
          ["question", [0, 1]],
        ]),
      ),
    );
    const original = await kb.ingest(tenantId, first);
    const elsewhere = await kb.ingest(otherTenantId, first);

    const replaced = await kb.ingest(tenantId, second);

    expect(replaced).toMatchObject({
      id: original.id,
      sourceId: first.sourceId,
      title: "Nurture playbook v2",
      text: "Nurture leads for two weeks.",
      embedding: [0, 1],
      createdAt: original.createdAt,
    });
    expect(replaced.url).toBeUndefined();
    expect(Date.parse(replaced.updatedAt)).toBeGreaterThanOrEqual(
      Date.parse(original.updatedAt),
    );
    expect(elsewhere.id).not.toBe(original.id);

    const result = await kb.query(tenantId, { query: "question" });
    expect(result.sources).toEqual([
      {
        sourceId: first.sourceId,
        title: "Nurture playbook v2",
        score: expect.closeTo(1, 6),
        excerpt: "Nurture leads for two weeks.",
      },
    ]);
    const untouched = await kb.query(otherTenantId, { query: "question" });
    expect(untouched.sources.map((source) => source.title)).toEqual([
      "Nurture playbook",
    ]);
  });

  it("keeps one document when the same sourceId is ingested twice at once", async () => {
    const tenantId = newTenantId();
    const first = doc({ title: "First" });
    const second = doc({ sourceId: first.sourceId, title: "Second" });
    const kb = createKnowledgeBase(
      createTableEmbeddingClient(
        model,
        new Map([
          [embeddingTextOf(first), [1, 0]],
          [embeddingTextOf(second), [1, 0]],
          ["question", [1, 0]],
        ]),
      ),
    );

    const [a, b] = await Promise.all([
      kb.ingest(tenantId, first),
      kb.ingest(tenantId, second),
    ]);

    expect(a.id).toBe(b.id);
    const result = await kb.query(tenantId, { query: "question" });
    expect(result.sources).toHaveLength(1);
    expect(["First", "Second"]).toContain(result.sources[0]?.title);
  });

  it("never compares a query with documents embedded by another model", async () => {
    const tenantId = newTenantId();
    const input = doc();
    const vectors = new Map([
      [embeddingTextOf(input), [1, 0]],
      ["question", [1, 0]],
    ]);
    const modelA = createKnowledgeBase(
      createTableEmbeddingClient(model, vectors),
    );
    const modelB = createKnowledgeBase(
      createTableEmbeddingClient("test-model-b", vectors),
    );
    await modelA.ingest(tenantId, input);

    expect((await modelB.query(tenantId, { query: "question" })).sources).toEqual(
      [],
    );
    expect((await modelA.query(tenantId, { query: "question" })).sources).toHaveLength(1);

    // Ingesting the source again with model B moves it to model B.
    const moved = await modelB.ingest(tenantId, input);
    expect(moved.embeddingModel).toBe("test-model-b");
    expect((await modelA.query(tenantId, { query: "question" })).sources).toEqual(
      [],
    );
    expect((await modelB.query(tenantId, { query: "question" })).sources).toHaveLength(1);
  });

  it("skips a stored vector whose length differs from the query's", async () => {
    const tenantId = newTenantId();
    const input = doc();
    const kb = createKnowledgeBase(
      createTableEmbeddingClient(
        model,
        new Map([
          [embeddingTextOf(input), [1, 0, 0]],
          ["question", [1, 0]],
        ]),
      ),
    );
    await kb.ingest(tenantId, input);

    expect((await kb.query(tenantId, { query: "question" })).sources).toEqual(
      [],
    );
  });

  it("writes nothing and keeps the earlier version when embedding fails", async () => {
    const tenantId = newTenantId();
    const input = doc();
    const working = createKnowledgeBase(
      createTableEmbeddingClient(
        model,
        new Map([
          [embeddingTextOf(input), [1, 0]],
          ["question", [1, 0]],
        ]),
      ),
    );
    const failing = createKnowledgeBase(failingEmbeddingClient(model));

    await expect(failing.ingest(tenantId, input)).rejects.toBeInstanceOf(
      EmbeddingClientError,
    );
    expect((await working.query(tenantId, { query: "question" })).sources).toEqual(
      [],
    );

    const stored = await working.ingest(tenantId, input);
    await expect(
      failing.ingest(tenantId, { ...input, title: "Changed" }),
    ).rejects.toBeInstanceOf(EmbeddingClientError);
    await expect(
      failing.query(tenantId, { query: "question" }),
    ).rejects.toBeInstanceOf(EmbeddingClientError);

    const result = await working.query(tenantId, { query: "question" });
    expect(result.sources.map((source) => source.title)).toEqual([stored.title]);
  });

  it("rejects invalid input before embedding anything", async () => {
    const tenantId = newTenantId();
    const embeddings = createTableEmbeddingClient(model, new Map());
    const kb = createKnowledgeBase(embeddings);

    await expect(
      kb.ingest(tenantId, { ...doc(), title: "  " }),
    ).rejects.toBeInstanceOf(ZodError);
    await expect(
      kb.query(tenantId, { query: "q", limit: 21 }),
    ).rejects.toBeInstanceOf(ZodError);
    expect(embeddings.calls).toEqual([]);
  });
};
