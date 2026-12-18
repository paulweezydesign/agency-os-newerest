import { InMemoryStore } from "@mastra/core/storage";
import { describe, expect, it } from "vitest";
import {
  AGENT_MEMORY_DEFAULT_MODEL,
  agentChatMemory,
  agentMemoryModel,
  createAgentMemory,
  getAgentMemory,
  isAgentMemoryEnabled,
} from "./agent-memory";

describe("agent memory settings", () => {
  it("is on wherever there is a database, unless turned off", () => {
    expect(isAgentMemoryEnabled({ MONGODB_URI: "mongodb://db/agencyos" })).toBe(true);
    expect(isAgentMemoryEnabled({})).toBe(false);
    expect(
      isAgentMemoryEnabled({ MONGODB_URI: "mongodb://db/agencyos", AGENCYOS_AGENT_MEMORY: " OFF " }),
    ).toBe(false);
  });

  it("uses the OpenAI model unless another is named", () => {
    expect(agentMemoryModel({})).toBe(AGENT_MEMORY_DEFAULT_MODEL);
    expect(agentMemoryModel({ AGENCYOS_AGENT_MEMORY_MODEL: "anthropic/claude-haiku-4-5" })).toBe(
      "anthropic/claude-haiku-4-5",
    );
  });

  it("keeps one thread per operator and agent, inside the operator's tenant", () => {
    expect(agentChatMemory({ tenantId: "t1", userId: "u1", agentName: "design" })).toEqual({
      resource: "operator:t1:u1",
      thread: "agent-chat:t1:u1:design",
    });
    expect(agentChatMemory({ tenantId: "t1", userId: "u2", agentName: "design" }).thread).not.toBe(
      agentChatMemory({ tenantId: "t1", userId: "u1", agentName: "design" }).thread,
    );
  });

  it("turns observational memory on, observing in the request rather than in the background", async () => {
    const memory = createAgentMemory({
      storage: new InMemoryStore(),
      model: AGENT_MEMORY_DEFAULT_MODEL,
    });
    const config = memory.getMergedThreadConfig();
    expect(config.observationalMemory).toMatchObject({
      model: AGENT_MEMORY_DEFAULT_MODEL,
      scope: "thread",
      observation: { messageTokens: 20_000, bufferTokens: false },
    });
  });

  it("gives no memory when it is off", async () => {
    await expect(getAgentMemory({ AGENCYOS_AGENT_MEMORY: "off", MONGODB_URI: "mongodb://x" })).resolves.toBeNull();
    await expect(getAgentMemory({})).resolves.toBeNull();
  });
});
