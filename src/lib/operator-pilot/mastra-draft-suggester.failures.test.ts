import { APICallError, type LanguageModelV2 } from "@ai-sdk/provider";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createMastraDraftSuggester } from "./mastra-draft-suggester";
import { reportPilotFailure } from "./report";

// Models that fail the way OpenAI does, without the network: every field Mastra could print carries the marker.
const MARKER = "provider-marker-9a07";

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

const modelThat = (doGenerate: LanguageModelV2["doGenerate"]): LanguageModelV2 => ({
  specificationVersion: "v2",
  provider: "stand-in",
  modelId: "stand-in-model",
  supportedUrls: {},
  doGenerate,
  doStream: async () => {
    throw new Error("The Nurture teammate only generates");
  },
});

const failing = (error: Error) =>
  modelThat(async () => {
    throw error;
  });

const models = {
  refused: () => failing(providerError(401)),
  // How the AI SDK reports a response body that breaks while it is read.
  broken: () =>
    failing(
      providerError(200, new TypeError("terminated", { cause: new Error(`read ECONNRESET ${MARKER}`) })),
    ),
  "rate-limited": () => failing(providerError(429)),
  "not JSON": () =>
    modelThat(async () => ({
      content: [{ type: "text", text: `Not JSON: ${MARKER}` }],
      finishReason: "stop",
      usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 },
      warnings: [],
    })),
};

const input = { name: "Sonoran Outdoor Co.", score: 45, route: "nurture", reason: "Ask about their timeline" } as const;

describe("the Nurture teammate when the model call fails", () => {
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
    ["refused", "AI_APICallError status 401"],
    ["broken", "AI_APICallError status 200 <- TypeError <- Error"],
    ["rate-limited", "AI_APICallError status 429"],
    ["not JSON", "Error <- ZodError"],
  ] as const)("leaves only the operator pilot's line in the log (%s)", async (failure, described) => {
    const suggestion = createMastraDraftSuggester("stand-in-model", models[failure]())
      .suggest(input, new AbortController().signal);
    const error = await suggestion.then(
      () => {
        throw new Error("expected a rejection");
      },
      (reason: unknown) => reason,
    );

    // What the pilot API does with the failure (runSuggestion in ./api).
    reportPilotFailure("AI draft request", error);

    expect(consoleCalls()).toEqual([[`[operator-pilot] AI draft request: ${described}`]]);
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });
});
