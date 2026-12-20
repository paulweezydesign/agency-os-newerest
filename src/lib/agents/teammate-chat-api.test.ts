import {
  APICallError,
  type LanguageModelV2,
  type LanguageModelV2StreamPart,
} from "@ai-sdk/provider";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createInMemoryAgentActionLogRepository } from "@/lib/agent-action-logs/agent-action-log-repository";
import type { AuthSession } from "@/lib/auth/session-context";
import {
  createSpawnedTeammateAgent,
  createTeammateAgent,
} from "@/mastra/agents/teammates";
import {
  AGENT_CHAT_FAILED_MESSAGE,
  type ChatStreamOutput,
} from "./project-manager-chat-api";
import { handleTeammateChat, type TeammateChatAgent } from "./teammate-chat-api";

const operatorSession: AuthSession = {
  user: { id: "user-operator", role: "agent-operator", tenantId: "tenant-default" },
};

class ProviderCallError extends Error {
  override name = "AI_APICallError";
}
const providerError = () =>
  new ProviderCallError("Incorrect API key provided: test-token at api.example.invalid");

/** Mirrors Mastra: textStream ends normally and the failure is left on `error`. */
const streamOutput = (chunks: string[], failure?: Error): ChatStreamOutput => {
  let finished = false;
  return {
    textStream: (async function* () {
      yield* chunks;
      finished = true;
    })(),
    get error() {
      return finished ? failure : undefined;
    },
  };
};

const agentWith = (
  overrides: Partial<TeammateChatAgent>,
): TeammateChatAgent => ({
  generate: vi.fn(async () => ({ text: "Done" })),
  stream: vi.fn(async () => streamOutput(["Done"])),
  ...overrides,
});

const chat = (agent: TeammateChatAgent, stream: boolean, agentName = "research") =>
  handleTeammateChat({
    session: operatorSession,
    body: { message: "Find three sources", stream },
    headers: new Headers({ "x-correlation-id": "corr-teammate" }),
    agent,
    agentName,
  });

const drain = async (stream: ReadableStream<Uint8Array>) => {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let text = "";
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return { text, failure: undefined };
      text += decoder.decode(value, { stream: true });
    }
  } catch (failure) {
    return { text, failure };
  }
};

describe("handleTeammateChat", () => {
  let logged: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
  });
  afterEach(() => {
    logged.mockRestore();
  });

  it("streams a reply with the agent name and correlation id", async () => {
    const result = await chat(agentWith({}), true);

    expect(result).toMatchObject({
      status: 200,
      body: { agentName: "research", correlationId: "corr-teammate" },
    });
    if (!result.stream) throw new Error("expected a stream");
    expect(await drain(result.stream)).toEqual({ text: "Done", failure: undefined });
  });

  it("gives a teammate with memory only the new message, on the operator's thread with that teammate", async () => {
    const agent = agentWith({ hasOwnMemory: () => true });
    await handleTeammateChat({
      session: operatorSession,
      body: {
        message: "What approach will you take?",
        history: [{ role: "user", content: "You have the landing page Task" }],
      },
      agent,
      agentName: "spawned:copywriter",
    });
    expect(agent.generate).toHaveBeenCalledWith("What approach will you take?", {
      requestContext: expect.anything(),
      memory: {
        resource: "operator:tenant-default:user-operator",
        thread: "agent-chat:tenant-default:user-operator:spawned:copywriter",
      },
      abortSignal: expect.any(AbortSignal),
    });
  });

  it("answers 502 with a safe message when generate fails", async () => {
    const result = await chat(
      agentWith({
        generate: vi.fn(async () => {
          throw providerError();
        }),
      }),
      false,
    );

    expect(result).toEqual({ status: 502, body: { error: AGENT_CHAT_FAILED_MESSAGE } });
    expect(logged).toHaveBeenCalledWith("[agents] research chat failed: AI_APICallError");
    expect(JSON.stringify(logged.mock.calls)).not.toContain("test-token");
  });

  it("answers 502 instead of a stream when a spawned teammate's first step fails", async () => {
    const result = await chat(
      agentWith({ stream: vi.fn(async () => streamOutput([], providerError())) }),
      true,
      "spawned:synthetic",
    );

    expect(result).toEqual({ status: 502, body: { error: AGENT_CHAT_FAILED_MESSAGE } });
    expect(result.stream).toBeUndefined();
    expect(logged).toHaveBeenCalledWith(
      "[agents] spawned:synthetic chat failed: AI_APICallError",
    );
  });

  it("fails the stream with a safe message when the model fails after some text", async () => {
    const result = await chat(
      agentWith({ stream: vi.fn(async () => streamOutput(["Found "], providerError())) }),
      true,
    );

    expect(result.status).toBe(200);
    if (!result.stream) throw new Error("expected a stream");
    const { text, failure } = await drain(result.stream);
    expect(text).toBe("Found ");
    expect((failure as Error).message).toBe(AGENT_CHAT_FAILED_MESSAGE);
    expect(String(failure)).not.toContain("example.invalid");
  });

  it("streams an empty 200 for a reply that is empty without failing", async () => {
    const result = await chat(
      agentWith({ stream: vi.fn(async () => streamOutput([])) }),
      true,
    );

    expect(result.status).toBe(200);
    if (!result.stream) throw new Error("expected a stream");
    expect(await drain(result.stream)).toEqual({ text: "", failure: undefined });
    expect(logged).not.toHaveBeenCalled();
  });
});

// A model that fails the way OpenAI does, without the network: every field Mastra could print carries the marker.
const MARKER = "provider-marker-3f9a";
type ModelFailure = "refused" | "dropped";
const failingModel = (failure: ModelFailure): LanguageModelV2 => {
  const refuse = async () => {
    throw new APICallError({
      message: `Incorrect API key provided: ${MARKER}`,
      url: `https://${MARKER}.example.invalid/v1/chat/completions`,
      requestBodyValues: { model: MARKER },
      statusCode: 401,
      responseHeaders: { "x-request-id": MARKER },
      responseBody: JSON.stringify({ error: { message: MARKER } }),
    });
  };
  // The connection drops once the response has begun: Node's fetch errors the body with a TypeError.
  const drop = async () => ({
    stream: new ReadableStream<LanguageModelV2StreamPart>({
      start: (controller) => {
        controller.enqueue({ type: "stream-start", warnings: [] });
        controller.error(
          new TypeError("terminated", {
            cause: new Error(`read ECONNRESET ${MARKER}`),
          }),
        );
      },
    }),
  });
  return {
    specificationVersion: "v2",
    provider: "stand-in",
    modelId: "stand-in-model",
    supportedUrls: {},
    doGenerate: refuse,
    doStream: failure === "refused" ? refuse : drop,
  };
};

const realTeammates = {
  research: (failure: ModelFailure) =>
    createTeammateAgent("research", {
      actionLogs: createInMemoryAgentActionLogRepository(),
      model: failingModel(failure),
    }),
  "spawned:synthetic": (failure: ModelFailure) =>
    createSpawnedTeammateAgent(
      {
        id: "spawned:synthetic",
        specialization: "motion-design",
        justification: "Need trailer motion",
      },
      {
        actionLogs: createInMemoryAgentActionLogRepository(),
        model: failingModel(failure),
      },
    ),
};

describe("a real teammate agent when its model call fails", () => {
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

  it.each([
    ["research", "refused", false, "AI_APICallError"],
    ["research", "refused", true, "AI_APICallError"],
    ["research", "dropped", true, "TypeError"],
    ["spawned:synthetic", "refused", false, "AI_APICallError"],
    ["spawned:synthetic", "refused", true, "AI_APICallError"],
    ["spawned:synthetic", "dropped", true, "TypeError"],
  ] as const)(
    "logs only the error's class (%s, %s, stream: %s)",
    async (name, failure, stream, errorClass) => {
      const result = await chat(realTeammates[name](failure), stream, name);

      expect(result).toEqual({ status: 502, body: { error: AGENT_CHAT_FAILED_MESSAGE } });
      expect(consoleCalls()).toEqual([[`[agents] ${name} chat failed: ${errorClass}`]]);
      expect(globalThis.fetch).not.toHaveBeenCalled();
    },
  );
});
