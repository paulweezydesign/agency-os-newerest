import { describe, expect, it, vi } from "vitest";

vi.mock("@ai-sdk/gateway", () => ({
  gateway: (modelId: string) => ({ provider: "gateway", modelId }),
}));

import { DEFAULT_MODEL_ID, getModel, isGatewayReachable, readLlmProvider, resolveModelId } from "./model";

describe("LLM provider switch", () => {
  it("keeps sending calls to OpenAI unless LLM_PROVIDER=gateway", () => {
    expect(readLlmProvider({})).toBe("openai");
    expect(readLlmProvider({ LLM_PROVIDER: "openai" })).toBe("openai");
    expect(readLlmProvider({ LLM_PROVIDER: "something-else" })).toBe("openai");
    expect(readLlmProvider({ LLM_PROVIDER: " Gateway " })).toBe("gateway");
  });

  it("picks the agent's own model, then MASTRA_MODEL, then the default", () => {
    expect(resolveModelId("project-manager", {})).toBe(DEFAULT_MODEL_ID);
    expect(resolveModelId("project-manager", { MASTRA_MODEL: "openai/gpt-4.1" })).toBe("openai/gpt-4.1");
    expect(
      resolveModelId("project-manager", {
        MASTRA_MODEL: "openai/gpt-4.1",
        MASTRA_MODEL_PROJECT_MANAGER: "anthropic/claude-sonnet",
      }),
    ).toBe("anthropic/claude-sonnet");
    expect(resolveModelId("tech-lead", { MASTRA_MODEL_PROJECT_MANAGER: "x/y", MASTRA_MODEL: "  " })).toBe(DEFAULT_MODEL_ID);
  });

  it("passes the plain id to Mastra for OpenAI and a gateway model for the gateway", () => {
    expect(getModel("tech-lead", {})).toBe(DEFAULT_MODEL_ID);
    expect(getModel("tech-lead", { LLM_PROVIDER: "gateway", MASTRA_MODEL_TECH_LEAD: "openai/gpt-4.1" })).toEqual({
      provider: "gateway",
      modelId: "openai/gpt-4.1",
    });
  });

  it("knows the gateway can sign in with a key or a Vercel deployment's token", () => {
    expect(isGatewayReachable({})).toBe(false);
    expect(isGatewayReachable({ AI_GATEWAY_API_KEY: "synthetic" })).toBe(true);
    expect(isGatewayReachable({ VERCEL_OIDC_TOKEN: "synthetic" })).toBe(true);
    expect(isGatewayReachable({ VERCEL: "1" })).toBe(true);
  });
});
