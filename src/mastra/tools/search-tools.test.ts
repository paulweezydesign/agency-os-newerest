import { RequestContext } from "@mastra/core/request-context";
import { describe, expect, it } from "vitest";
import { createInMemoryAgentActionLogRepository } from "@/lib/agent-action-logs/agent-action-log-repository";
import { createInMemoryExaClient } from "@/lib/exa/exa-client.fake";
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
