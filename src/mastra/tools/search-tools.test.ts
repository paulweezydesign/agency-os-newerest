import { RequestContext } from "@mastra/core/request-context";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createInMemoryAgentActionLogRepository,
  type AgentActionLogRepository,
} from "@/lib/agent-action-logs/agent-action-log-repository";
import { createInMemoryExaClient } from "@/lib/exa/exa-client.fake";
import { IntegrationNotConfiguredError } from "@/lib/integrations/errors";
import { notConfiguredError } from "@/lib/integrations/registry";
import { createHashEmbeddingClient } from "@/lib/rag/embeddings.fake";
import type { KnowledgeDocument } from "@/lib/rag/knowledge-base";
import { createInMemoryKnowledgeBase } from "@/lib/rag/knowledge-base.fake";
import { createResearchTools } from "./search-tools";

const toolContext = (tenantId: string, correlationId: string) => {
  const requestContext = new RequestContext();
  requestContext.set("tenantId", tenantId);
  requestContext.set("correlationId", correlationId);
  return { requestContext } as never;
};

describe("createResearchTools", () => {
  it("runs exaSearch and logs the call", async () => {
    const actionLogs = createInMemoryAgentActionLogRepository();
    const tools = createResearchTools({
      actionLogs,
      exa: createInMemoryExaClient([
        {
          title: "Exa result",
          url: "https://example.com/r",
          snippet: "research snippet",
        },
      ]),
      knowledgeBase: createInMemoryKnowledgeBase(createHashEmbeddingClient()),
    });

    const result = (await tools.exaSearch.execute!(
      { query: "research", numResults: 3 },
      toolContext("tenant-a", "corr-1"),
    )) as { results: unknown[] };

    expect(result.results).toHaveLength(1);
    const logs = await actionLogs.listByCorrelationId("tenant-a", "corr-1");
    expect(logs[0]).toMatchObject({
      agentName: "research",
      toolName: "exaSearch",
      status: "success",
    });
  });

  it("ingests and queries with source attribution", async () => {
    const actionLogs = createInMemoryAgentActionLogRepository();
    const tools = createResearchTools({
      actionLogs,
      exa: createInMemoryExaClient(),
      knowledgeBase: createInMemoryKnowledgeBase(createHashEmbeddingClient()),
    });

    await tools.ingestDocument.execute!(
      {
        sourceId: "src-1",
        title: "RAG notes",
        text: "Vector search returns attributed excerpts.",
        url: "https://example.com/rag",
      },
      toolContext("tenant-a", "corr-2"),
    );

    const result = (await tools.queryKnowledge.execute!(
      { query: "attributed excerpts", limit: 3 },
      toolContext("tenant-a", "corr-3"),
    )) as {
      answer: string;
      sources: Array<{ sourceId: string; title: string }>;
    };

    expect(result.sources[0]?.sourceId).toBe("research:src-1");
    expect(result.sources[0]?.title).toBe("RAG notes");
    expect(result.answer.length).toBeGreaterThan(0);

    const ingestLogs = await actionLogs.listByCorrelationId(
      "tenant-a",
      "corr-2",
    );
    const queryLogs = await actionLogs.listByCorrelationId(
      "tenant-a",
      "corr-3",
    );
    expect(ingestLogs[0]?.toolName).toBe("ingestDocument");
    expect(queryLogs[0]?.toolName).toBe("queryKnowledge");
  });

  it("keeps the agent's documents apart from an operator's document with the same sourceId", async () => {
    const actionLogs = createInMemoryAgentActionLogRepository();
    const documents: KnowledgeDocument[] = [];
    const knowledgeBase = createInMemoryKnowledgeBase(
      createHashEmbeddingClient(),
      documents,
    );
    const tools = createResearchTools({
      actionLogs,
      exa: createInMemoryExaClient(),
      knowledgeBase,
    });
    await knowledgeBase.ingest("tenant-a", {
      sourceId: "pricing-policy",
      title: "Pricing policy",
      text: "Written by an operator.",
    });

    const result = await tools.ingestDocument.execute!(
      {
        sourceId: "pricing-policy",
        title: "Pricing policy",
        text: "Text a web page asked the agent to store.",
      },
      toolContext("tenant-a", "corr-4"),
    );

    expect(result).toMatchObject({ sourceId: "research:pricing-policy" });
    expect(
      documents.map(({ sourceId, text }) => ({ sourceId, text })),
    ).toEqual([
      { sourceId: "pricing-policy", text: "Written by an operator." },
      {
        sourceId: "research:pricing-policy",
        text: "Text a web page asked the agent to store.",
      },
    ]);
    const logs = await actionLogs.listByCorrelationId("tenant-a", "corr-4");
    expect(logs[0]?.output).toEqual({
      id: documents[1]?.id,
      sourceId: "research:pricing-policy",
    });
  });

  it("replaces its own research document when given the sourceId it returned", async () => {
    const documents: KnowledgeDocument[] = [];
    const tools = createResearchTools({
      actionLogs: createInMemoryAgentActionLogRepository(),
      exa: createInMemoryExaClient(),
      knowledgeBase: createInMemoryKnowledgeBase(
        createHashEmbeddingClient(),
        documents,
      ),
    });
    const ingest = (sourceId: string, text: string) =>
      tools.ingestDocument.execute!(
        { sourceId, title: "Competitor notes", text },
        toolContext("tenant-a", "corr-5"),
      );

    await ingest("competitors", "First pass.");
    await ingest("research:competitors", "Second pass.");

    expect(
      documents.map(({ sourceId, text }) => ({ sourceId, text })),
    ).toEqual([{ sourceId: "research:competitors", text: "Second pass." }]);
  });

  it("says in the ingest tool's description that it never replaces an operator's document", () => {
    const tools = createResearchTools({
      actionLogs: createInMemoryAgentActionLogRepository(),
      exa: createInMemoryExaClient(),
      knowledgeBase: createInMemoryKnowledgeBase(createHashEmbeddingClient()),
    });

    expect(tools.ingestDocument.description).toContain('"research:" prefix');
    expect(tools.ingestDocument.description).toContain("never an operator's");
  });
});

describe("research tools when the audit log cannot be written", () => {
  const EXA_NOT_CONNECTED =
    "Web research (Exa) is not connected. Set EXA_API_KEY in the server environment.";
  const OPENAI_NOT_CONNECTED =
    "AI model (OpenAI) is not connected. Set OPENAI_API_KEY in the server environment.";

  /**
   * From here on every append fails as a database write does: a round trip
   * later, so a tool has to wait for it, and with a host in its message.
   */
  const failAppends = (actionLogs: AgentActionLogRepository) => {
    vi.spyOn(actionLogs, "append").mockImplementation(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
      throw Object.assign(new Error("connection to db.example.test:27017 closed"), { name: "MongoNetworkError" });
    });
    return vi.spyOn(console, "error").mockImplementation(() => undefined);
  };

  /** The tools with Exa and the knowledge base failing as they do before their keys are set. */
  const disconnectedTools = () => {
    const actionLogs = createInMemoryAgentActionLogRepository();
    const tools = createResearchTools({
      actionLogs,
      exa: {
        search: async () => {
          throw notConfiguredError("exa", {});
        },
      },
      knowledgeBase: {
        ingest: async () => {
          throw notConfiguredError("openai", {});
        },
        query: async () => {
          throw notConfiguredError("openai", {});
        },
      },
    });
    return { tools, actionLogs };
  };

  const failureOf = (call: Promise<unknown>) =>
    call.then(() => undefined, (error: unknown) => error);

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("exaSearch fails with Exa's own error, not the error entry's", async () => {
    const { tools, actionLogs } = disconnectedTools();
    const logged = failAppends(actionLogs);

    const failure = await failureOf(
      tools.exaSearch.execute!(
        { query: "competitors", numResults: 3 },
        toolContext("tenant-a", "corr-down-search"),
      ),
    );

    expect(failure).toBeInstanceOf(IntegrationNotConfiguredError);
    expect(failure).toHaveProperty("message", EXA_NOT_CONNECTED);
    expect(logged.mock.calls).toEqual([
      [
        "[agents] research exaSearch failed and its error entry was not written (correlation corr-down-search): MongoNetworkError",
      ],
    ]);
  });

  it("ingestDocument fails with the knowledge base's own error, not the error entry's", async () => {
    const { tools, actionLogs } = disconnectedTools();
    const logged = failAppends(actionLogs);

    const failure = await failureOf(
      tools.ingestDocument.execute!(
        { sourceId: "competitors", title: "Competitor notes", text: "First pass." },
        toolContext("tenant-a", "corr-down-ingest"),
      ),
    );

    expect(failure).toBeInstanceOf(IntegrationNotConfiguredError);
    expect(failure).toHaveProperty("message", OPENAI_NOT_CONNECTED);
    expect(logged.mock.calls).toEqual([
      [
        "[agents] research ingestDocument failed and its error entry was not written (correlation corr-down-ingest): MongoNetworkError",
      ],
    ]);
  });

  it("queryKnowledge fails with the knowledge base's own error, not the error entry's", async () => {
    const { tools, actionLogs } = disconnectedTools();
    const logged = failAppends(actionLogs);

    const failure = await failureOf(
      tools.queryKnowledge.execute!(
        { query: "competitors", limit: 3 },
        toolContext("tenant-a", "corr-down-query"),
      ),
    );

    expect(failure).toBeInstanceOf(IntegrationNotConfiguredError);
    expect(failure).toHaveProperty("message", OPENAI_NOT_CONNECTED);
    expect(logged.mock.calls).toEqual([
      [
        "[agents] research queryKnowledge failed and its error entry was not written (correlation corr-down-query): MongoNetworkError",
      ],
    ]);
  });

  it("still writes each tool's error entry when the log works, and rethrows the tool's error", async () => {
    const { tools, actionLogs } = disconnectedTools();
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const context = toolContext("tenant-a", "corr-refused");

    await expect(
      tools.exaSearch.execute!({ query: "competitors", numResults: 3 }, context),
    ).rejects.toThrow(EXA_NOT_CONNECTED);
    await expect(
      tools.ingestDocument.execute!(
        { sourceId: "competitors", title: "Competitor notes", text: "First pass." },
        context,
      ),
    ).rejects.toThrow(OPENAI_NOT_CONNECTED);
    await expect(
      tools.queryKnowledge.execute!({ query: "competitors", limit: 3 }, context),
    ).rejects.toThrow(OPENAI_NOT_CONNECTED);

    expect(await actionLogs.listByCorrelationId("tenant-a", "corr-refused")).toEqual([
      expect.objectContaining({
        agentName: "research",
        toolName: "exaSearch",
        status: "error",
        output: { error: EXA_NOT_CONNECTED },
      }),
      expect.objectContaining({
        agentName: "research",
        toolName: "ingestDocument",
        status: "error",
        output: { error: OPENAI_NOT_CONNECTED },
      }),
      expect.objectContaining({
        agentName: "research",
        toolName: "queryKnowledge",
        status: "error",
        output: { error: OPENAI_NOT_CONNECTED },
      }),
    ]);
    expect(logged).not.toHaveBeenCalled();
  });
});
