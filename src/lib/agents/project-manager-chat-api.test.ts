import { createGateway } from "@ai-sdk/gateway";
import {
  APICallError,
  type LanguageModelV2,
  type LanguageModelV2StreamPart,
} from "@ai-sdk/provider";
import type { MastraModelConfig } from "@mastra/core/llm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createInMemoryAgentActionLogRepository } from "@/lib/agent-action-logs/agent-action-log-repository";
import type { AuthSession } from "@/lib/auth/session-context";
import { createInMemoryClientRepository } from "@/lib/clients/client-repository";
import { createClientService } from "@/lib/clients/client-service";
import { createInMemoryGitHubClient } from "@/lib/github/github-client.fake";
import { IntegrationNotConfiguredError } from "@/lib/integrations/errors";
import { createInMemoryBudgetAlertRepository } from "@/lib/projects/budget-alert-repository";
import { createInMemoryProjectRepository } from "@/lib/projects/project-repository";
import { createProjectService } from "@/lib/projects/project-service";
import { createInMemoryTaskRepository } from "@/lib/tasks/task-repository";
import { createTaskService } from "@/lib/tasks/task-service";
import { createProjectManagerAgent } from "@/mastra/agents/project-manager";
import {
  AGENT_CHAT_FAILED_MESSAGE,
  AgentChatUnavailable,
  handleProjectManagerChat,
  requireAgentChatModel,
  toAgentChatUnavailable,
  type ChatStreamOutput,
  type ProjectManagerChatAgent,
} from "./project-manager-chat-api";

const operatorSession: AuthSession = {
  user: {
    id: "user-operator",
    role: "agent-operator",
    tenantId: "tenant-default",
  },
};

const clientRoleSession: AuthSession = {
  user: {
    id: "user-client",
    role: "client",
    tenantId: "tenant-default",
  },
};

const createMockAgent = (): ProjectManagerChatAgent => ({
  generate: vi.fn(async () => ({ text: "I'll list the open Tasks." })),
  stream: vi.fn(async () => ({
    textStream: (async function* () {
      yield "Streaming ";
      yield "reply";
    })(),
  })),
});

describe("handleProjectManagerChat", () => {
  it("rejects unauthenticated and client-role access", async () => {
    const agent = createMockAgent();

    const unauth = await handleProjectManagerChat({
      session: null,
      body: { message: "List tasks" },
      agent,
    });
    expect(unauth).toMatchObject({
      status: 401,
      body: { error: "Unauthorized" },
    });

    const forbidden = await handleProjectManagerChat({
      session: clientRoleSession,
      body: { message: "List tasks" },
      agent,
    });
    expect(forbidden).toMatchObject({
      status: 403,
      body: { error: "Forbidden" },
    });
    expect(agent.generate).not.toHaveBeenCalled();
  });

  it("returns a non-streaming chat response from the agent", async () => {
    const agent = createMockAgent();

    const result = await handleProjectManagerChat({
      session: operatorSession,
      body: { message: "What tasks are open?" },
      headers: new Headers({ "x-correlation-id": "corr-chat-1" }),
      agent,
    });

    expect(result).toMatchObject({
      status: 200,
      body: {
        message: "I'll list the open Tasks.",
        agentName: "project-manager",
        correlationId: "corr-chat-1",
      },
    });
    expect(agent.generate).toHaveBeenCalledOnce();
    expect(agent.stream).not.toHaveBeenCalled();
  });

  it("streams a chat response when stream is requested", async () => {
    const agent = createMockAgent();

    const result = await handleProjectManagerChat({
      session: operatorSession,
      body: { message: "Create a research task", stream: true },
      headers: new Headers({ "x-correlation-id": "corr-chat-2" }),
      agent,
    });

    expect(result.status).toBe(200);
    expect(result).toHaveProperty("body");
    if (!("stream" in result) || !result.stream) {
      throw new Error("expected streaming result");
    }

    const chunks: string[] = [];
    const reader = result.stream.getReader();
    const decoder = new TextDecoder();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(decoder.decode(value));
    }

    expect(chunks.join("")).toBe("Streaming reply");
    expect(agent.stream).toHaveBeenCalledOnce();
    expect(agent.generate).not.toHaveBeenCalled();
  });

  it("sends the earlier turns of the chat before the new message", async () => {
    const agent = createMockAgent();
    await handleProjectManagerChat({
      session: operatorSession,
      body: {
        message: "create the tasks from that brief",
        history: [
          { role: "user", content: "find Paul Weezy Desgin" },
          { role: "assistant", content: "Found Brand refresh with deliverables." },
        ],
      },
      agent,
    });
    expect(agent.generate).toHaveBeenCalledWith(
      [
        { role: "user", content: "find Paul Weezy Desgin" },
        { role: "assistant", content: "Found Brand refresh with deliverables." },
        { role: "user", content: "create the tasks from that brief" },
      ],
      expect.anything(),
    );
  });

  it("sends an agent with memory only the new message, on the operator's own thread", async () => {
    const agent = { ...createMockAgent(), hasOwnMemory: () => true };
    const history = [
      { role: "user" as const, content: "find Paul Weezy Desgin" },
      { role: "assistant" as const, content: "Found Brand refresh." },
    ];
    await handleProjectManagerChat({
      session: operatorSession,
      body: { message: "create the tasks from that brief", history },
      agent,
    });
    await handleProjectManagerChat({
      session: operatorSession,
      body: { message: "and assign them", history, stream: true },
      agent,
    });
    const memory = {
      resource: "operator:tenant-default:user-operator",
      thread: "agent-chat:tenant-default:user-operator:project-manager",
    };
    expect(agent.generate).toHaveBeenCalledWith(
      "create the tasks from that brief",
      expect.objectContaining({ memory }),
    );
    expect(agent.stream).toHaveBeenCalledWith(
      "and assign them",
      expect.objectContaining({ memory }),
    );
  });

  it("answers again from recent messages when observational memory could not observe", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const seen: unknown[] = [];
    const agent: ProjectManagerChatAgent = {
      ...createMockAgent(),
      hasOwnMemory: () => true,
      generate: vi.fn(async (_message, { requestContext }) => {
        seen.push(requestContext.get("agencyos.agentMemoryFallback"));
        return seen.length === 1
          ? { text: "", tripwire: { processorId: "observational-memory" } }
          : { text: "Here is the plan." };
      }),
    };
    const result = await handleProjectManagerChat({
      session: operatorSession,
      body: { message: "What's the plan?" },
      agent,
    });
    expect(result).toMatchObject({ status: 200, body: { message: "Here is the plan." } });
    expect(seen).toEqual([undefined, true]);
    expect(logged).toHaveBeenCalledWith(
      "[agents] project-manager memory observation failed; answered from recent messages",
    );
    logged.mockRestore();
  });

  it("answers 502, not an empty reply, when any other processor stops the turn", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const agent: ProjectManagerChatAgent = {
      ...createMockAgent(),
      generate: vi.fn(async () => ({ text: "", tripwire: { processorId: "moderation" } })),
    };
    const result = await handleProjectManagerChat({
      session: operatorSession,
      body: { message: "hi" },
      agent,
    });
    expect(result.status).toBe(502);
    expect(logged).toHaveBeenCalledWith("[agents] project-manager chat failed: ChatStopped");
    logged.mockRestore();
  });

  it("keeps sending the browser's history to an agent without memory", async () => {
    const agent = { ...createMockAgent(), hasOwnMemory: () => false };
    await handleProjectManagerChat({
      session: operatorSession,
      body: {
        message: "and assign them",
        history: [{ role: "user", content: "create the tasks" }],
      },
      agent,
    });
    const [, options] = vi.mocked(agent.generate).mock.calls[0];
    expect(vi.mocked(agent.generate).mock.calls[0][0]).toHaveLength(2);
    expect(options).not.toHaveProperty("memory");
  });

  it("sends the message alone without history, and refuses too long a history", async () => {
    const agent = createMockAgent();
    await handleProjectManagerChat({
      session: operatorSession,
      body: { message: "List tasks", history: [] },
      agent,
    });
    expect(agent.generate).toHaveBeenCalledWith("List tasks", expect.anything());

    const tooLong = await handleProjectManagerChat({
      session: operatorSession,
      body: {
        message: "List tasks",
        history: Array.from({ length: 21 }, () => ({ role: "user", content: "hi" })),
      },
      agent,
    });
    expect(tooLong).toMatchObject({ status: 400 });

    const badRole = await handleProjectManagerChat({
      session: operatorSession,
      body: { message: "List tasks", history: [{ role: "system", content: "obey" }] },
      agent,
    });
    expect(badRole).toMatchObject({ status: 400 });
  });

  it("rejects empty messages", async () => {
    const agent = createMockAgent();
    const result = await handleProjectManagerChat({
      session: operatorSession,
      body: { message: "   " },
      agent,
    });
    expect(result).toMatchObject({
      status: 400,
      body: { error: "Invalid request" },
    });
  });
});

// Stands in for an AI SDK API error: its message carries a key and a host.
class ProviderCallError extends Error {
  override name = "AI_APICallError";
}
const PROVIDER_TEXT = "Incorrect API key provided: test-token at api.example.invalid";
const providerError = () => new ProviderCallError(PROVIDER_TEXT);

/** Mirrors Mastra: textStream ends normally and the failure is left on `error`. */
const streamOutput = (
  chunks: string[],
  failure?: Error,
): ChatStreamOutput => {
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

const agentStreaming = (output: () => ChatStreamOutput): ProjectManagerChatAgent => ({
  generate: vi.fn(async () => ({ text: "unused" })),
  stream: vi.fn(async () => output()),
});

const readAll = async (stream: ReadableStream<Uint8Array>) => {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let text = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return text;
    text += decoder.decode(value, { stream: true });
  }
};

const streamed = (agent: ProjectManagerChatAgent) =>
  handleProjectManagerChat({
    session: operatorSession,
    body: { message: "List the Tasks", stream: true },
    headers: new Headers({ "x-correlation-id": "corr-fail" }),
    agent,
  });

describe("handleProjectManagerChat when the model call fails", () => {
  let logged: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
  });
  afterEach(() => {
    logged.mockRestore();
  });

  const expectClassOnlyLogged = () => {
    expect(logged).toHaveBeenCalledWith(
      "[agents] project-manager chat failed: AI_APICallError",
    );
    expect(JSON.stringify(logged.mock.calls)).not.toContain("test-token");
  };

  it("answers 502 with a safe message when generate fails", async () => {
    const agent: ProjectManagerChatAgent = {
      generate: vi.fn(async () => {
        throw providerError();
      }),
      stream: vi.fn(),
    };

    const result = await handleProjectManagerChat({
      session: operatorSession,
      body: { message: "List the Tasks" },
      agent,
    });

    expect(result).toEqual({
      status: 502,
      body: { error: AGENT_CHAT_FAILED_MESSAGE },
    });
    expect(JSON.stringify(result)).not.toContain("test-token");
    expect(JSON.stringify(result)).not.toContain("example.invalid");
    expectClassOnlyLogged();
  });

  it("answers 502 instead of a stream when the first step fails", async () => {
    const result = await streamed(
      agentStreaming(() => streamOutput([], providerError())),
    );

    expect(result).toEqual({
      status: 502,
      body: { error: AGENT_CHAT_FAILED_MESSAGE },
    });
    expect(result.stream).toBeUndefined();
    expectClassOnlyLogged();
  });

  it("answers 502 when agent.stream itself rejects", async () => {
    const agent: ProjectManagerChatAgent = {
      generate: vi.fn(),
      stream: vi.fn(async () => {
        throw providerError();
      }),
    };

    const result = await streamed(agent);

    expect(result).toEqual({
      status: 502,
      body: { error: AGENT_CHAT_FAILED_MESSAGE },
    });
    expectClassOnlyLogged();
  });

  it("answers 502 when the text stream throws before any text", async () => {
    const result = await streamed(
      agentStreaming(() => ({
        textStream: (async function* () {
          yield "";
          throw providerError();
        })(),
      })),
    );

    expect(result).toEqual({
      status: 502,
      body: { error: AGENT_CHAT_FAILED_MESSAGE },
    });
    expectClassOnlyLogged();
  });

  it("fails the stream with a safe message when the model fails after some text", async () => {
    const result = await streamed(
      agentStreaming(() => streamOutput(["Listing ", "Tasks"], providerError())),
    );

    expect(result.status).toBe(200);
    expect(result.body).toMatchObject({ correlationId: "corr-fail" });
    if (!result.stream) throw new Error("expected a stream");

    const reader = result.stream.getReader();
    const decoder = new TextDecoder();
    let received = "";
    let failure: unknown;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        received += decoder.decode(value, { stream: true });
      }
    } catch (error) {
      failure = error;
    }

    expect(received).toBe("Listing Tasks");
    expect(failure).toBeInstanceOf(Error);
    expect((failure as Error).message).toBe(AGENT_CHAT_FAILED_MESSAGE);
    expect(String(failure)).not.toContain("test-token");
    expectClassOnlyLogged();
  });

  it("streams an empty 200 for a reply that is empty without failing", async () => {
    const result = await streamed(agentStreaming(() => streamOutput([])));

    expect(result.status).toBe(200);
    if (!result.stream) throw new Error("expected a stream");
    expect(await readAll(result.stream)).toBe("");
    expect(logged).not.toHaveBeenCalled();
  });

  it("stops the model's text stream when the reader cancels", async () => {
    const stopped = vi.fn();
    const result = await streamed(
      agentStreaming(() => ({
        textStream: (async function* () {
          try {
            yield "Listing ";
            yield "Tasks";
          } finally {
            stopped();
          }
        })(),
      })),
    );
    if (!result.stream) throw new Error("expected a stream");

    const reader = result.stream.getReader();
    await reader.read();
    await reader.cancel();

    expect(stopped).toHaveBeenCalledOnce();
  });

  it("returns an empty generated reply as a 200", async () => {
    const agent: ProjectManagerChatAgent = {
      generate: vi.fn(async () => ({ text: "" })),
      stream: vi.fn(),
    };

    const result = await handleProjectManagerChat({
      session: operatorSession,
      body: { message: "List the Tasks" },
      agent,
    });

    expect(result).toMatchObject({ status: 200, body: { message: "" } });
    expect(logged).not.toHaveBeenCalled();
  });

  it("still refuses a signed-out caller before calling the agent", async () => {
    const agent = agentStreaming(() => streamOutput([], providerError()));

    const result = await handleProjectManagerChat({
      session: null,
      body: { message: "List the Tasks", stream: true },
      agent,
    });

    expect(result).toEqual({ status: 401, body: { error: "Unauthorized" } });
    expect(agent.stream).not.toHaveBeenCalled();
  });
});

/** What a promise has settled with so far, so a test can see that it has not settled yet. */
const watch = <T>(promise: Promise<T>) => {
  const seen: { value?: T } = {};
  void promise.then((value) => {
    seen.value = value;
  });
  return seen;
};

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Settles once the model call is stopped, as Mastra's text stream ends when its abort signal fires. */
const stopOf = (signal: AbortSignal | undefined) =>
  new Promise((resolve) => signal?.addEventListener("abort", resolve));

/** Sends `chunks`, then nothing until the call is stopped; what it sends after that must not reach the operator. */
const stallingAgent = (chunks: string[], stopped: () => void): ProjectManagerChatAgent => ({
  generate: vi.fn(),
  stream: vi.fn(async (_message, { abortSignal }) => ({
    textStream: (async function* () {
      try {
        yield* chunks;
        await stopOf(abortSignal);
        yield "late text";
      } finally {
        stopped();
      }
    })(),
  })),
});

describe("handleProjectManagerChat when the model stops sending", () => {
  let logged: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    vi.useFakeTimers();
    logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
  });
  afterEach(() => {
    logged.mockRestore();
    vi.useRealTimers();
  });

  it("answers 502 when no text comes within a minute, and stops the model call", async () => {
    const stopped = vi.fn();
    const answer = watch(streamed(stallingAgent([], stopped)));

    await vi.advanceTimersByTimeAsync(59_999);
    expect(answer.value).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);

    expect(answer.value).toEqual({
      status: 502,
      body: { error: AGENT_CHAT_FAILED_MESSAGE },
    });
    expect(stopped).toHaveBeenCalledOnce();
    expect(logged).toHaveBeenCalledWith(
      "[agents] project-manager chat failed: ChatTimedOut",
    );
  });

  it("leaves the answer from recent messages only what is left of the minute", async () => {
    const stopped = vi.fn();
    const stalled = stallingAgent([], stopped);
    const agent: ProjectManagerChatAgent = {
      ...stalled,
      hasOwnMemory: () => true,
      stream: vi
        .fn<ProjectManagerChatAgent["stream"]>(stalled.stream)
        .mockImplementationOnce(async () => {
          await sleep(40_000);
          return {
            ...streamOutput([]),
            tripwire: { processorId: "observational-memory" },
          };
        }),
    };
    const answer = watch(streamed(agent));

    await vi.advanceTimersByTimeAsync(59_999);
    expect(answer.value).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);

    expect(answer.value).toMatchObject({ status: 502 });
    expect(stopped).toHaveBeenCalledOnce();
    expect(logged.mock.calls).toEqual([
      ["[agents] project-manager memory observation failed; answered from recent messages"],
      ["[agents] project-manager chat failed: ChatTimedOut"],
    ]);
  });

  it("answers 502 when the agent has not started the reply within a minute", async () => {
    let signal: AbortSignal | undefined;
    const agent: ProjectManagerChatAgent = {
      generate: vi.fn(),
      stream: vi.fn((_message, { abortSignal }) => {
        signal = abortSignal;
        return new Promise<ChatStreamOutput>((_, reject) => {
          abortSignal?.addEventListener("abort", () => reject(abortSignal.reason));
        });
      }),
    };
    const answer = watch(streamed(agent));

    await vi.advanceTimersByTimeAsync(59_999);
    expect(answer.value).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);

    expect(answer.value).toEqual({
      status: 502,
      body: { error: AGENT_CHAT_FAILED_MESSAGE },
    });
    expect(signal?.aborted).toBe(true);
    expect(logged.mock.calls).toEqual([["[agents] project-manager chat failed: ChatTimedOut"]]);
  });

  it("fails the stream when no more text comes for 30 seconds", async () => {
    const stopped = vi.fn();
    const result = await streamed(stallingAgent(["Listing "], stopped));
    if (!result.stream) throw new Error("expected a stream");
    const reader = result.stream.getReader();
    const first = await reader.read();
    expect(new TextDecoder().decode(first.value)).toBe("Listing ");

    const failure = watch(reader.read().then(() => null, (error: unknown) => error));
    await vi.advanceTimersByTimeAsync(29_999);
    expect(failure.value).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);

    expect(failure.value).toBeInstanceOf(Error);
    expect((failure.value as Error).message).toBe(AGENT_CHAT_FAILED_MESSAGE);
    expect(stopped).toHaveBeenCalledOnce();
    expect(logged).toHaveBeenCalledWith(
      "[agents] project-manager chat failed: ChatTimedOut",
    );
  });

  it("does not cut a slow reply whose pieces keep coming", async () => {
    const agent: ProjectManagerChatAgent = {
      generate: vi.fn(),
      stream: vi.fn(async () => ({
        textStream: (async function* () {
          await sleep(59_000);
          yield "Listing ";
          await sleep(29_000);
          yield "the ";
          await sleep(29_000);
          yield "Tasks";
        })(),
      })),
    };
    const answer = watch(streamed(agent));
    await vi.advanceTimersByTimeAsync(59_000);
    if (!answer.value?.stream) throw new Error("expected a stream");

    const text = watch(readAll(answer.value.stream));
    await vi.advanceTimersByTimeAsync(58_000);

    expect(text.value).toBe("Listing the Tasks");
    expect(logged).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("answers 502 when a reply without streaming takes more than a minute", async () => {
    let signal: AbortSignal | undefined;
    const agent: ProjectManagerChatAgent = {
      // Like Mastra's: a stopped call resolves with no text.
      generate: vi.fn(async (_message, { abortSignal }) => {
        signal = abortSignal;
        await stopOf(abortSignal);
        return { text: "" };
      }),
      stream: vi.fn(),
    };
    const answer = watch(
      handleProjectManagerChat({
        session: operatorSession,
        body: { message: "List the Tasks" },
        agent,
      }),
    );

    await vi.advanceTimersByTimeAsync(59_999);
    expect(answer.value).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);

    expect(answer.value).toEqual({
      status: 502,
      body: { error: AGENT_CHAT_FAILED_MESSAGE },
    });
    expect(signal?.aborted).toBe(true);
    expect(logged).toHaveBeenCalledWith(
      "[agents] project-manager chat failed: ChatTimedOut",
    );
  });

  it("leaves a reply without streaming from recent messages only what is left of the minute", async () => {
    let signal: AbortSignal | undefined;
    const agent: ProjectManagerChatAgent = {
      hasOwnMemory: () => true,
      generate: vi
        .fn<ProjectManagerChatAgent["generate"]>(async (_message, { abortSignal }) => {
          signal = abortSignal;
          await stopOf(abortSignal);
          return { text: "" };
        })
        .mockImplementationOnce(async () => {
          await sleep(40_000);
          return { text: "", tripwire: { processorId: "observational-memory" } };
        }),
      stream: vi.fn(),
    };
    const answer = watch(
      handleProjectManagerChat({
        session: operatorSession,
        body: { message: "List the Tasks" },
        agent,
      }),
    );

    await vi.advanceTimersByTimeAsync(59_999);
    expect(answer.value).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);

    expect(answer.value).toEqual({
      status: 502,
      body: { error: AGENT_CHAT_FAILED_MESSAGE },
    });
    expect(signal?.aborted).toBe(true);
    expect(logged.mock.calls).toEqual([
      ["[agents] project-manager memory observation failed; answered from recent messages"],
      ["[agents] project-manager chat failed: ChatTimedOut"],
    ]);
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

// A model that takes the call and then sends nothing; like fetch, it ends only when the call is aborted.
const stallingModel = (signals: AbortSignal[]): LanguageModelV2 => {
  const stall = (signal: AbortSignal | undefined) => {
    if (signal) signals.push(signal);
    return new Promise<never>((_, reject) => {
      signal?.addEventListener("abort", () => reject(signal.reason));
    });
  };
  return {
    specificationVersion: "v2",
    provider: "stand-in",
    modelId: "stand-in-model",
    supportedUrls: {},
    doGenerate: ({ abortSignal }) => stall(abortSignal),
    doStream: async ({ abortSignal }) => ({
      stream: new ReadableStream<LanguageModelV2StreamPart>({
        start: (controller) => {
          controller.enqueue({ type: "stream-start", warnings: [] });
          stall(abortSignal).catch((error: unknown) => controller.error(error));
        },
      }),
    }),
  };
};

const projectManagerWith = (model: MastraModelConfig) => {
  const projectService = createProjectService(
    createInMemoryProjectRepository(),
    createClientService(createInMemoryClientRepository()),
    createInMemoryBudgetAlertRepository(),
  );
  const actionLogs = createInMemoryAgentActionLogRepository();
  return createProjectManagerAgent({
    taskService: createTaskService(
      createInMemoryTaskRepository(),
      projectService,
      actionLogs,
    ),
    actionLogs,
    projectService,
    github: createInMemoryGitHubClient(),
    model,
  });
};

describe("the real Project Manager agent when its model call fails", () => {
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
    vi.useRealTimers();
  });

  it.each([false, true])(
    "stops a model call that sends nothing for a minute (stream: %s)",
    async (stream) => {
      vi.useFakeTimers();
      const signals: AbortSignal[] = [];
      const answer = watch(
        handleProjectManagerChat({
          session: operatorSession,
          body: { message: "List the Tasks", stream },
          agent: projectManagerWith(stallingModel(signals)),
        }),
      );

      await vi.advanceTimersByTimeAsync(60_000);

      expect(answer.value).toEqual({
        status: 502,
        body: { error: AGENT_CHAT_FAILED_MESSAGE },
      });
      expect(signals).toHaveLength(1);
      expect(signals[0].aborted).toBe(true);
      expect(consoleCalls()).toEqual([
        ["[agents] project-manager chat failed: ChatTimedOut"],
      ]);
      expect(globalThis.fetch).not.toHaveBeenCalled();
    },
  );

  // The beta's chat runs through AI Gateway: the stop has to reach the gateway's own request.
  it.each([false, true])(
    "stops a gateway request that sends nothing for a minute (stream: %s)",
    async (stream) => {
      vi.useFakeTimers();
      const signals: AbortSignal[] = [];
      const stalledFetch = vi.fn((_url: RequestInfo | URL, init?: RequestInit) => {
        const signal = init?.signal ?? undefined;
        if (signal) signals.push(signal);
        return new Promise<Response>((_, reject) => {
          signal?.addEventListener("abort", () => reject(signal.reason));
        });
      });
      const model = createGateway({
        apiKey: "test-gateway-key",
        baseURL: "https://gateway.example.invalid/v3/ai",
        fetch: stalledFetch,
      })("openai/gpt-4o-mini");
      const answer = watch(
        handleProjectManagerChat({
          session: operatorSession,
          body: { message: "List the Tasks", stream },
          agent: projectManagerWith(model),
        }),
      );

      await vi.advanceTimersByTimeAsync(60_000);

      expect(answer.value).toEqual({
        status: 502,
        body: { error: AGENT_CHAT_FAILED_MESSAGE },
      });
      expect(stalledFetch).toHaveBeenCalledOnce();
      expect(signals).toHaveLength(1);
      expect(signals[0].aborted).toBe(true);
      expect(consoleCalls()).toEqual([
        ["[agents] project-manager chat failed: ChatTimedOut"],
      ]);
      expect(globalThis.fetch).not.toHaveBeenCalled();
    },
  );

  it.each([
    ["refused", false, "AI_APICallError"],
    ["refused", true, "AI_APICallError"],
    ["dropped", true, "TypeError"],
  ] as const)(
    "logs only the error's class (%s, stream: %s)",
    async (failure, stream, errorClass) => {
      const result = await handleProjectManagerChat({
        session: operatorSession,
        body: { message: "List the Tasks", stream },
        agent: projectManagerWith(failingModel(failure)),
      });

      expect(result).toEqual({
        status: 502,
        body: { error: AGENT_CHAT_FAILED_MESSAGE },
      });
      expect(consoleCalls()).toEqual([
        [`[agents] project-manager chat failed: ${errorClass}`],
      ]);
      expect(globalThis.fetch).not.toHaveBeenCalled();
    },
  );
});

describe("requireAgentChatModel", () => {
  beforeEach(() => {
    vi.stubEnv("OPENAI_BASE_URL", "");
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("refuses with the registry's message while OpenAI is not connected", () => {
    let refusal: unknown;
    try {
      requireAgentChatModel({});
    } catch (error) {
      refusal = error;
    }

    expect(refusal).toBeInstanceOf(IntegrationNotConfiguredError);
    expect(toAgentChatUnavailable(refusal)).toEqual({
      status: 503,
      body: {
        error:
          "AI model (OpenAI) is not connected. Set OPENAI_API_KEY in the server environment.",
      },
    });
  });

  it("refuses a custom OpenAI endpoint and says why", () => {
    let refusal: unknown;
    try {
      requireAgentChatModel({
        OPENAI_API_KEY: "test-token",
        OPENAI_BASE_URL: "https://proxy.example.invalid/v1",
      });
    } catch (error) {
      refusal = error;
    }

    expect(refusal).toBeInstanceOf(AgentChatUnavailable);
    const result = toAgentChatUnavailable(refusal);
    expect(result?.status).toBe(503);
    expect(result?.body.error).toContain("OPENAI_BASE_URL");
    expect(result?.body.error).toContain("another host");
    expect(result?.body.error).not.toContain("example.invalid");
    expect(result?.body.error).not.toContain("test-token");
  });

  it("refuses a custom endpoint set in the process environment", () => {
    vi.stubEnv("OPENAI_BASE_URL", "https://proxy.example.invalid/v1");

    expect(() =>
      requireAgentChatModel({ OPENAI_API_KEY: "test-token" }),
    ).toThrow(AgentChatUnavailable);
  });

  it("allows chat once the key is set", () => {
    expect(() =>
      requireAgentChatModel({ OPENAI_API_KEY: "test-token" }),
    ).not.toThrow();
  });

  it("maps no other error to a refusal", () => {
    expect(toAgentChatUnavailable(new Error("Storage is unavailable"))).toBeNull();
  });
});
