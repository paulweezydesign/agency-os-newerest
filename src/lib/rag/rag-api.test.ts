import { describe, expect, it } from "vitest";
import type { AuthSession } from "@/lib/auth/session-context";
import { notConfiguredError } from "@/lib/integrations/registry";
import { EmbeddingClientError } from "./embeddings";
import { createHashEmbeddingClient } from "./embeddings.fake";
import type { KnowledgeBase } from "./knowledge-base";
import { createInMemoryKnowledgeBase } from "./knowledge-base.fake";
import { handleIngestDocument, handleQueryKnowledge } from "./rag-api";

const operator: AuthSession = {
  user: { id: "operator-1", role: "agent-operator", tenantId: "tenant-a" },
};

const failingKnowledgeBase = (error: Error): KnowledgeBase => ({
  ingest: async () => {
    throw error;
  },
  query: async () => {
    throw error;
  },
});

const body = { sourceId: "doc-1", title: "Title", text: "Some text" };

describe("rag api", () => {
  it("ingests and queries for the operator's Tenant", async () => {
    const knowledgeBase = createInMemoryKnowledgeBase(createHashEmbeddingClient());

    const ingested = await handleIngestDocument({ session: operator, knowledgeBase, body });
    const queried = await handleQueryKnowledge({
      session: operator,
      knowledgeBase,
      body: { query: "some text" },
    });

    expect(ingested).toEqual({
      status: 201,
      body: { id: expect.any(String), sourceId: "doc-1", title: "Title" },
    });
    expect(queried.status).toBe(200);
    expect(queried.body).toMatchObject({ sources: [{ sourceId: "doc-1" }] });
  });

  it("answers 503 with the not-connected message when OpenAI is not configured", async () => {
    const knowledgeBase = failingKnowledgeBase(notConfiguredError("openai"));
    const expected = {
      status: 503,
      body: {
        error:
          "AI model (OpenAI) is not connected. Set OPENAI_API_KEY in the server environment.",
      },
    };

    expect(await handleIngestDocument({ session: operator, knowledgeBase, body })).toEqual(expected);
    expect(
      await handleQueryKnowledge({ session: operator, knowledgeBase, body: { query: "q" } }),
    ).toEqual(expected);
  });

  it("answers 502 with the scrubbed provider message when OpenAI fails", async () => {
    const knowledgeBase = failingKnowledgeBase(
      new EmbeddingClientError("AI model (OpenAI) request failed (500)", { status: 500 }),
    );

    expect(
      await handleQueryKnowledge({ session: operator, knowledgeBase, body: { query: "q" } }),
    ).toEqual({
      status: 502,
      body: { error: "AI model (OpenAI) request failed (500)" },
    });
  });

  it("keeps 400 for invalid input and rethrows other failures", async () => {
    const knowledgeBase = failingKnowledgeBase(new Error("MONGODB_URI is required"));

    expect(
      await handleIngestDocument({ session: operator, knowledgeBase, body: { title: "x" } }),
    ).toEqual({ status: 400, body: { error: "Invalid request" } });
    await expect(
      handleQueryKnowledge({ session: operator, knowledgeBase, body: { query: "q" } }),
    ).rejects.toThrow("MONGODB_URI is required");
  });

  it("refuses an operator sourceId in the Research agent's namespace without ingesting", async () => {
    const knowledgeBase = createInMemoryKnowledgeBase(createHashEmbeddingClient());

    const refused = await handleIngestDocument({
      session: operator,
      knowledgeBase,
      body: { ...body, sourceId: "research:doc-1" },
    });
    const queried = await handleQueryKnowledge({
      session: operator,
      knowledgeBase,
      body: { query: "some text" },
    });

    expect(refused.status).toBe(400);
    expect(refused.body).toEqual({ error: expect.stringContaining('"research:"') });
    expect(queried.body).toMatchObject({ sources: [] });
  });

  it("checks access before the knowledge base", async () => {
    const knowledgeBase = failingKnowledgeBase(notConfiguredError("openai"));

    expect(await handleQueryKnowledge({ session: null, knowledgeBase, body: { query: "q" } })).toEqual({
      status: 401,
      body: { error: "Unauthorized" },
    });
  });
});
