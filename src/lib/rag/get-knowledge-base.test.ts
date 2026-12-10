import { afterEach, describe, expect, it, vi } from "vitest";
import { ZodError } from "zod";
import { IntegrationNotConfiguredError } from "@/lib/integrations/errors";
import type { EmbeddingClient } from "./embeddings";
import { createInMemoryKnowledgeBase } from "./knowledge-base.fake";

const mocks = vi.hoisted(() => ({
  connectMongo: vi.fn(async () => ({ ready: true })),
  embeddingClients: [] as EmbeddingClient[],
}));

vi.mock("@/lib/db/mongodb", () => ({ connectMongo: mocks.connectMongo }));
vi.mock("./mongoose-knowledge-base", () => ({
  createMongooseKnowledgeBase: (embeddings: EmbeddingClient) => {
    mocks.embeddingClients.push(embeddings);
    return createInMemoryKnowledgeBase(embeddings);
  },
}));

const { getKnowledgeBase } = await import("./get-knowledge-base");

afterEach(() => {
  vi.unstubAllEnvs();
  mocks.connectMongo.mockClear();
  mocks.embeddingClients.length = 0;
});

describe("getKnowledgeBase", () => {
  it("fails closed without OPENAI_API_KEY and never touches MongoDB", async () => {
    const kb = getKnowledgeBase();

    const ingest = kb.ingest("tenant-a", {
      sourceId: "doc-1",
      title: "Title",
      text: "Text",
    });
    await expect(ingest).rejects.toBeInstanceOf(IntegrationNotConfiguredError);
    await expect(ingest).rejects.toThrow(
      "AI model (OpenAI) is not connected. Set OPENAI_API_KEY in the server environment.",
    );
    await expect(
      kb.query("tenant-a", { query: "anything" }),
    ).rejects.toBeInstanceOf(IntegrationNotConfiguredError);
    expect(mocks.connectMongo).not.toHaveBeenCalled();
  });

  it("is built without I/O and reads the key on each call", async () => {
    const kb = getKnowledgeBase();
    expect(mocks.connectMongo).not.toHaveBeenCalled();

    vi.stubEnv("OPENAI_API_KEY", "test-token");
    vi.stubEnv("AGENCYOS_EMBEDDING_MODEL", "text-embedding-3-large");
    // An invalid query is refused before any embedding request.
    await expect(kb.query("tenant-a", { query: " " })).rejects.toBeInstanceOf(
      ZodError,
    );

    expect(mocks.connectMongo).toHaveBeenCalledTimes(1);
    expect(mocks.embeddingClients.map((client) => client.model)).toEqual([
      "text-embedding-3-large",
    ]);
  });

  it("embeds with text-embedding-3-small by default", async () => {
    vi.stubEnv("OPENAI_API_KEY", "test-token");
    await expect(
      getKnowledgeBase().query("tenant-a", { query: "" }),
    ).rejects.toBeInstanceOf(ZodError);

    expect(mocks.embeddingClients[0]?.model).toBe("text-embedding-3-small");
  });
});
