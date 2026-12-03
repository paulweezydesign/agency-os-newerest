import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OPENAI_AGENT_MODEL } from "@/lib/agent-runs/openai-bounded-generator";
import { pilotDraftAssistEnabled } from "./config";
import { createPilotDraftSuggester, DraftSuggesterUnavailable, withDeadline } from "./draft-suggester";

const mocks = vi.hoisted(() => ({ create: vi.fn(() => ({ modelId: "openai/gpt-6-astra", suggest: vi.fn() })) }));
vi.mock("./mastra-draft-suggester", () => ({ createMastraDraftSuggester: mocks.create }));
const env = { AGENCYOS_OPERATOR_PILOT: "true", AGENCYOS_OPERATOR_PILOT_AI_DRAFT: "true", OPENAI_API_KEY: "synthetic-test-key" };
const preview = { NODE_ENV: "production", VERCEL_ENV: "preview" };

beforeEach(() => { vi.stubEnv("OPENAI_BASE_URL", undefined); });
afterEach(() => { vi.clearAllMocks(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); vi.useRealTimers(); });

describe("AI draft suggestion switch", () => {
  it("is off by default and needs the pilot, its own flag and rehearsal mode", () => {
    expect(pilotDraftAssistEnabled({})).toBe(false);
    expect(pilotDraftAssistEnabled({ AGENCYOS_OPERATOR_PILOT: "true" })).toBe(false);
    expect(pilotDraftAssistEnabled({ AGENCYOS_OPERATOR_PILOT_AI_DRAFT: "true" })).toBe(false);
    expect(pilotDraftAssistEnabled(env)).toBe(true);
    expect(pilotDraftAssistEnabled({ ...env, ...preview })).toBe(true);
    for (const off of [
      { AGENCYOS_OPERATOR_PILOT_AI_DRAFT: "TRUE" }, { AGENCYOS_OPERATOR_PILOT_AI_DRAFT: "1" },
      { VERCEL_ENV: "production" }, { VERCEL_TARGET_ENV: "production" }, { NODE_ENV: "production" },
      { AGENCYOS_DRY_RUN_WORKFLOW: "true" },
      // Real leads are a valid pilot mode on a protected Preview, and suggestions stay off there.
      { ...preview, AGENCYOS_OPERATOR_PILOT_REAL_LEADS: "true" },
    ]) expect(pilotDraftAssistEnabled({ ...env, ...off })).toBe(false);
  });
});

describe("pilot draft suggester configuration", () => {
  it.each([
    { ...env, AGENCYOS_OPERATOR_PILOT_AI_DRAFT: "false" },
    { ...env, AGENCYOS_OPERATOR_PILOT: "false" },
    { ...env, VERCEL_ENV: "production" },
    { ...env, ...preview, AGENCYOS_OPERATOR_PILOT_REAL_LEADS: "true" },
    { ...env, OPENAI_API_KEY: undefined },
    { ...env, OPENAI_API_KEY: "  " },
    { ...env, OPENAI_BASE_URL: "https://example.test/v1" },
  ])("rejects unapproved configuration before constructing a provider", async invalid => {
    await expect(createPilotDraftSuggester(invalid)).rejects.toBeInstanceOf(DraftSuggesterUnavailable);
    expect(mocks.create).not.toHaveBeenCalled();
  });

  it("selects only the approved model, with bounded provider options, without a request", async () => {
    const fetch = vi.fn(); vi.stubGlobal("fetch", fetch);
    const suggester = await createPilotDraftSuggester(env);
    expect(suggester.modelId).toBe(OPENAI_AGENT_MODEL);
    expect(mocks.create).toHaveBeenCalledExactlyOnceWith(OPENAI_AGENT_MODEL,
      { id: OPENAI_AGENT_MODEL, apiKey: "synthetic-test-key" },
      { openai: { transport: "fetch", reasoningEffort: "low", store: false, serviceTier: "default" } });
    expect(fetch).not.toHaveBeenCalled();
  });

  it("ignores a model named in the environment: there is one approved model and no fallback", async () => {
    await createPilotDraftSuggester({ ...env, AGENCYOS_AGENT_RUN_MODEL: "openai/gpt-6-luna", OPENAI_MODEL: "gpt-6-luna" });
    expect(mocks.create).toHaveBeenCalledExactlyOnceWith(OPENAI_AGENT_MODEL, expect.objectContaining({ id: OPENAI_AGENT_MODEL }), expect.anything());
  });

  it("never includes a key or custom endpoint in configuration errors", async () => {
    const failure = await createPilotDraftSuggester({ ...env, OPENAI_BASE_URL: "https://example.test/private" }).catch((error: unknown) => error);
    expect(String(failure)).toContain("Custom OpenAI endpoints are not supported");
    expect(String(failure)).not.toMatch(/synthetic-test-key|example\.test/);
  });

  it("rejects a process endpoint override even when a separate configuration is supplied", async () => {
    vi.stubEnv("OPENAI_BASE_URL", "https://example.test/v1");
    await expect(createPilotDraftSuggester(env)).rejects.toThrow("Custom OpenAI endpoints are not supported");
    expect(mocks.create).not.toHaveBeenCalled();
  });
});

describe("model call deadline", () => {
  it("returns a result that arrives in time and leaves no timer behind", async () => {
    vi.useFakeTimers();
    await expect(withDeadline(async () => "done", 1_000)).resolves.toBe("done");
    expect(vi.getTimerCount()).toBe(0);
  });

  it("fails and signals cancellation at the deadline, even if the call never settles", async () => {
    vi.useFakeTimers();
    let seen: AbortSignal | undefined;
    const call = withDeadline((signal) => { seen = signal; return new Promise<never>(() => undefined); }, 30_000);
    const outcome = call.catch((error: unknown) => error);
    await vi.advanceTimersByTimeAsync(29_999);
    expect(seen?.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(String(await outcome)).toContain("deadline exceeded");
    expect(seen?.aborted).toBe(true);
  });

  it("passes on the call's own failure and clears the timer", async () => {
    vi.useFakeTimers();
    await expect(withDeadline(() => { throw new Error("provider refused"); }, 1_000)).rejects.toThrow("provider refused");
    expect(vi.getTimerCount()).toBe(0);
  });
});
