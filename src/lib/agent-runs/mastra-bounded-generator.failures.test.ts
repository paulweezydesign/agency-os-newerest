import { APICallError, type LanguageModelV2 } from "@ai-sdk/provider";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createMastraBoundedGenerator } from "./mastra-bounded-generator";

// Models that fail the way OpenAI does, without the network: every field Mastra could print carries the marker.
const MARKER = "provider-marker-5c2e";
const usage = { inputTokens: 1, outputTokens: 1, totalTokens: 2 };

const providerError = (statusCode: number, cause?: unknown) =>
  new APICallError({
    message: `Synthetic provider failure: ${MARKER}`,
    url: `https://${MARKER}.example.invalid/v1/responses`,
    requestBodyValues: { model: MARKER, input: MARKER },
    statusCode,
    responseHeaders: { "x-request-id": MARKER },
    responseBody: JSON.stringify({ error: { message: MARKER } }),
    cause,
  });

const failedCalls = {
  refused: () => providerError(401),
  // How the AI SDK reports a response body that breaks while it is read.
  broken: () =>
    providerError(
      200,
      new TypeError("terminated", { cause: new Error(`read ECONNRESET ${MARKER}`) }),
    ),
  "rate-limited": () => providerError(429),
};

const modelThat = (doGenerate: LanguageModelV2["doGenerate"]): LanguageModelV2 => ({
  specificationVersion: "v2",
  provider: "stand-in",
  modelId: "stand-in-model",
  supportedUrls: {},
  doGenerate,
  doStream: async () => {
    throw new Error("The bounded agents only generate");
  },
});

const failing = (failure: keyof typeof failedCalls) =>
  modelThat(async () => {
    throw failedCalls[failure]();
  });

const task = { title: "Task", description: "Fictional" };

describe("the bounded agents when the model call fails", () => {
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

  it.each(["refused", "broken", "rate-limited"] as const)(
    "log nothing (%s)",
    async (failure) => {
      const generator = createMastraBoundedGenerator("stand-in-model", failing(failure));
      const signal = new AbortController().signal;

      await expect(generator.orchestrate("Fictional exercise", vi.fn(), signal)).rejects.toThrow(MARKER);
      await expect(generator.produceBrief(task, signal)).rejects.toThrow(MARKER);

      expect(consoleCalls()).toEqual([]);
      expect(globalThis.fetch).not.toHaveBeenCalled();
    },
  );

  it("log nothing when the Tech Lead's brief is not JSON", async () => {
    const generator = createMastraBoundedGenerator(
      "stand-in-model",
      modelThat(async () => ({
        content: [{ type: "text", text: `Not JSON: ${MARKER}` }],
        finishReason: "stop",
        usage,
        warnings: [],
      })),
    );

    await expect(generator.produceBrief(task, new AbortController().signal)).rejects.toThrow();

    expect(consoleCalls()).toEqual([]);
  });

  it("name the Task tool, not its arguments, when the arguments are not JSON", async () => {
    const input = `{"title":"${MARKER}`;
    const commit = vi.fn();
    const generator = createMastraBoundedGenerator(
      "stand-in-model",
      modelThat(async () => ({
        content: [{ type: "tool-call", toolCallId: "call-1", toolName: "createTask", input }],
        finishReason: "tool-calls",
        usage,
        warnings: [],
      })),
    );

    await generator.orchestrate("Fictional exercise", commit, new AbortController().signal);

    expect(commit).not.toHaveBeenCalled();
    // Mastra's stream converter writes this line with console.error itself; no logger reaches it.
    expect(consoleCalls()).toEqual([
      [
        "Error converting tool call input to JSON",
        { toolCallId: "call-1", toolName: "createTask", inputLength: input.length },
      ],
    ]);
  });
});
