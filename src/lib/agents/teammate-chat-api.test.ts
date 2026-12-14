import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AuthSession } from "@/lib/auth/session-context";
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
