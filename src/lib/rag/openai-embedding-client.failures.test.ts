import type { LanguageModelV2 } from "@ai-sdk/provider";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createInMemoryAgentActionLogRepository } from "@/lib/agent-action-logs/agent-action-log-repository";
import { handleTeammateChat } from "@/lib/agents/teammate-chat-api";
import type { AuthSession } from "@/lib/auth/session-context";
import { createInMemoryExaClient } from "@/lib/exa/exa-client.fake";
import { handleConnectionCheck } from "@/lib/integrations/connection-checks";
import type { IntegrationFetch } from "@/lib/integrations/http";
import { createTeammateAgent } from "@/mastra/agents/teammates";
import { createInMemoryKnowledgeBase } from "./knowledge-base.fake";
import { createOpenAiEmbeddingClient } from "./openai-embedding-client";
import { handleIngestDocument, handleQueryKnowledge } from "./rag-api";

// OpenAI failing the way it does, without the network: every field anything could print carries the marker.
const MARKER = "provider-marker-3f81";
const API_KEY = "test-token";
const noSleep = async () => {};

const failedResponse = (status: number) =>
  new Response(
    JSON.stringify({ error: { message: `Synthetic failure ${MARKER}`, type: MARKER, param: MARKER, code: MARKER } }),
    { status, headers: { "content-type": "application/json", "x-request-id": MARKER } },
  );

const failures: [string, IntegrationFetch][] = [
  ["refused", async () => failedResponse(401)],
  ["rejected", async () => failedResponse(400)],
  ["server error", async () => failedResponse(500)],
  [
    "unreachable",
    async () => {
      throw new TypeError("fetch failed", { cause: new Error(`getaddrinfo ENOTFOUND ${MARKER}`) });
    },
  ],
  [
    "broken while read",
    async () =>
      new Response(
        new ReadableStream({
          start: (controller) => {
            controller.enqueue(new TextEncoder().encode(`{"error":{"message":"${MARKER}`));
            controller.error(new TypeError("terminated", { cause: new Error(`read ECONNRESET ${MARKER}`) }));
          },
        }),
        { status: 200, headers: { "x-request-id": MARKER } },
      ),
  ],
];

const knowledgeBaseOn = (fetch: IntegrationFetch) =>
  createInMemoryKnowledgeBase(createOpenAiEmbeddingClient({ OPENAI_API_KEY: API_KEY }, { fetch, sleep: noSleep }));

const session: AuthSession = { user: { id: "user-operator", role: "agent-operator", tenantId: "tenant-default" } };
const usage = { inputTokens: 1, outputTokens: 1, totalTokens: 2 };

// Calls the Research teammate's ingestDocument tool once, then answers.
const researchModel = (): LanguageModelV2 => {
  let calls = 0;
  return {
    specificationVersion: "v2",
    provider: "stand-in",
    modelId: "stand-in-model",
    supportedUrls: {},
    doGenerate: async () => {
      calls += 1;
      if (calls > 1) {
        return { content: [{ type: "text", text: "The document was not stored." }], finishReason: "stop", usage, warnings: [] };
      }
      const input = JSON.stringify({ sourceId: "doc-1", title: "Doc", text: "Some text" });
      return {
        content: [{ type: "tool-call", toolCallId: "call-1", toolName: "ingestDocument", input }],
        finishReason: "tool-calls",
        usage,
        warnings: [],
      };
    },
    doStream: async () => {
      throw new Error("The test only generates");
    },
  };
};

describe("the knowledge base when OpenAI fails", () => {
  const methods = ["debug", "error", "info", "log", "trace", "warn"] as const;
  let consoleCalls: () => unknown[][];
  beforeEach(() => {
    const spies = methods.map((method) =>
      vi.spyOn(console, method).mockImplementation(() => undefined),
    );
    consoleCalls = () => spies.flatMap((spy) => spy.mock.calls);
    vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("no network in tests"));
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it.each(failures)("answers 502 to the operator and logs nothing (%s)", async (_failure, fetch) => {
    const ingested = await handleIngestDocument({
      session,
      knowledgeBase: knowledgeBaseOn(fetch),
      body: { sourceId: "doc-1", title: "Doc", text: "Some text" },
    });
    const queried = await handleQueryKnowledge({ session, knowledgeBase: knowledgeBaseOn(fetch), body: { query: "text" } });
    const checked = await handleConnectionCheck({
      session,
      integrationId: "openai",
      env: { OPENAI_API_KEY: API_KEY },
      fetch,
      sleep: noSleep,
    });

    expect([ingested.status, queried.status, checked.status]).toEqual([502, 502, 502]);
    expect(consoleCalls()).toEqual([]);
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  it.each(failures)("records the Research teammate's failed ingestDocument call and logs nothing (%s)", async (_failure, fetch) => {
    const actionLogs = createInMemoryAgentActionLogRepository();
    const agent = createTeammateAgent("research", {
      actionLogs,
      model: researchModel(),
      research: { exa: createInMemoryExaClient(), knowledgeBase: knowledgeBaseOn(fetch) },
    });

    const result = await handleTeammateChat({
      session,
      agentName: "research",
      body: { message: "Store this document", stream: false },
      agent,
    });

    expect(result.status).toBe(200);
    const { entries } = await actionLogs.listPage({ tenantId: "tenant-default", limit: 10 });
    expect(entries.map(({ toolName, status }) => ({ toolName, status }))).toEqual([
      { toolName: "ingestDocument", status: "error" },
    ]);
    expect(consoleCalls()).toEqual([]);
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });
});
