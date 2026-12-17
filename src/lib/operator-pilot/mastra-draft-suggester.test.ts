import { noopLogger } from "@mastra/core/logger";
import { describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ generate: vi.fn(), registerPrimitives: vi.fn(), configs: [] as Record<string, unknown>[] }));
vi.mock("@mastra/core/agent", () => ({ Agent: class {
  generate = mocks.generate;
  __registerPrimitives = mocks.registerPrimitives;
  constructor(config: Record<string, unknown>) { mocks.configs.push(config); }
} }));
import { createMastraDraftSuggester } from "./mastra-draft-suggester";

const input = { name: "Sonoran Outdoor Co.", score: 45, route: "nurture", reason: "Ask about their timeline" } as const;
const content = { subject: "A quick question", body: "When would you like to launch?\n\n[Your name]" };

describe("bounded Nurture teammate", () => {
  it("is tool-free, single-step and unable to retry, and is told its input is untrusted", async () => {
    mocks.configs.length = 0;
    mocks.generate.mockReset().mockResolvedValue({ finishReason: "stop", object: content });
    const suggester = createMastraDraftSuggester("approved/model", "approved/model", { openai: { store: false } });
    const signal = new AbortController().signal;
    expect(await suggester.suggest(input, signal)).toEqual(content);
    expect(suggester.modelId).toBe("approved/model");
    expect(mocks.configs).toHaveLength(1);
    expect(mocks.configs[0]).toMatchObject({ id: "bounded-nurture", name: "Nurture", model: "approved/model", maxRetries: 0, tools: {} });
    const instructions = String(mocks.configs[0]!.instructions);
    expect(instructions).toContain("untrusted data");
    expect(instructions).toContain("you send nothing");
    expect(mocks.generate).toHaveBeenCalledExactlyOnceWith(JSON.stringify(input), expect.objectContaining({
      maxSteps: 1, maxProcessorRetries: 0, errorProcessors: [], abortSignal: signal, toolChoice: "none",
      modelSettings: { maxOutputTokens: 1500, maxRetries: 0 }, providerOptions: { openai: { store: false } },
      structuredOutput: expect.objectContaining({ errorStrategy: "strict" }),
    }));
  });

  it("gives the agent Mastra's no-op logger as a primitive, which also reaches the model wrapper", async () => {
    mocks.registerPrimitives.mockClear();
    mocks.generate.mockReset().mockResolvedValue({ finishReason: "stop", object: content });
    await createMastraDraftSuggester("approved/model", "approved/model").suggest(input, new AbortController().signal);
    expect(mocks.registerPrimitives).toHaveBeenCalledExactlyOnceWith({ logger: noopLogger });
  });

  it("gives the model the four named fields and nothing else from the caller's record", async () => {
    mocks.generate.mockReset().mockResolvedValue({ finishReason: "stop", object: content });
    const record = { ...input, email: "sonoran@example.test", tenantId: "studio", history: [{ note: "private" }] };
    await createMastraDraftSuggester("approved/model", "approved/model").suggest(record, new AbortController().signal);
    expect(JSON.parse(mocks.generate.mock.calls[0]![0])).toEqual(input);
  });

  it.each(["length", "content-filter", "error", "tool-calls", "unknown", undefined])("rejects non-complete output %s", async finishReason => {
    mocks.generate.mockReset().mockResolvedValue({ finishReason, object: content });
    const suggester = createMastraDraftSuggester("approved/model", "approved/model");
    await expect(suggester.suggest(input, new AbortController().signal)).rejects.toThrow("did not complete");
  });

  it.each([{ error: new Error("provider said no") }, { tripwire: { reason: "blocked" } }])("rejects a stopped response that carries %o", async extra => {
    mocks.generate.mockReset().mockResolvedValue({ finishReason: "stop", object: content, ...extra });
    const suggester = createMastraDraftSuggester("approved/model", "approved/model");
    await expect(suggester.suggest(input, new AbortController().signal)).rejects.toThrow("did not complete");
  });

  it("keeps a reported provider error as the cause, for the server log", async () => {
    const provider = Object.assign(new Error("Incorrect API key provided"), { name: "AI_APICallError", statusCode: 401 });
    mocks.generate.mockReset().mockResolvedValue({ finishReason: "error", error: provider });
    const failure = await createMastraDraftSuggester("approved/model", "approved/model")
      .suggest(input, new AbortController().signal).catch((error: unknown) => error);
    expect(failure).toMatchObject({ name: "PilotFault", message: "Nurture response did not complete", cause: provider });
  });

  it("does not initialize or invoke a model after cancellation", async () => {
    mocks.generate.mockReset(); mocks.configs.length = 0;
    const controller = new AbortController(); controller.abort();
    const suggester = createMastraDraftSuggester("approved/model", "approved/model");
    await expect(suggester.suggest(input, controller.signal)).rejects.toThrow();
    expect(mocks.generate).not.toHaveBeenCalled(); expect(mocks.configs).toHaveLength(0);
  });

  it("discards a result that arrives after cancellation", async () => {
    const controller = new AbortController();
    mocks.generate.mockReset().mockImplementation(async () => { controller.abort(); return { finishReason: "stop", object: content }; });
    const suggester = createMastraDraftSuggester("approved/model", "approved/model");
    await expect(suggester.suggest(input, controller.signal)).rejects.toThrow();
  });
});
