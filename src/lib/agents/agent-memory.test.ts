import { InMemoryStore } from "@mastra/core/storage";
import { describe, expect, it, vi } from "vitest";
import {
  AGENT_MEMORY_DEFAULT_MODEL,
  CLIENT_MEMORY_INSTRUCTIONS,
  clientWorkingMemorySchema,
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
    const config = memory.observational.getMergedThreadConfig();
    expect(memory.history.getMergedThreadConfig().observationalMemory).toBeFalsy();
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

describe("loadAgentMemory", () => {
  it("answers without memory, logging only the error class, when the store cannot be reached", async () => {
    const { loadAgentMemory } = await import("./agent-memory");
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const connect = await import("@/lib/db/mongodb");
    vi.spyOn(connect, "connectMongo").mockRejectedValueOnce(
      Object.assign(new Error("connect ECONNREFUSED secret-host:27017"), { name: "MongooseServerSelectionError" }),
    );
    await expect(loadAgentMemory({ MONGODB_URI: "mongodb://secret-host/agencyos" })).resolves.toBeUndefined();
    expect(logged).toHaveBeenCalledWith("[agents] agent memory unavailable: MongooseServerSelectionError");
    expect(JSON.stringify(logged.mock.calls)).not.toContain("secret-host");
    logged.mockRestore();
  });
});

describe("shared Client working memory", () => {
  const at = new Date(Date.UTC(2026, 11, 18, 12, 0));
  const operator = (agentName: string, userId = "u1") => agentChatMemory({ tenantId: "t1", userId, agentName });

  const withThreads = async () => {
    const memory = createAgentMemory({ storage: new InMemoryStore(), model: AGENT_MEMORY_DEFAULT_MODEL });
    for (const scope of [operator("design"), operator("project-manager"), operator("project-manager", "u2")]) {
      await memory.observational.saveThread({
        thread: { id: scope.thread, resourceId: scope.resource, title: "", createdAt: at, updatedAt: at },
      });
    }
    return memory;
  };

  it("is one record per operator, kept as Client notes, that only the chat agent updates", () => {
    const memory = createAgentMemory({ storage: new InMemoryStore(), model: AGENT_MEMORY_DEFAULT_MODEL });
    for (const view of [memory.observational, memory.history]) {
      expect(view.getMergedThreadConfig().workingMemory).toMatchObject({
        enabled: true,
        scope: "resource",
        schema: clientWorkingMemorySchema,
        agentManaged: true,
        useStateSignals: false,
      });
    }
    // The Observer reads tool results and briefs too, so it must not write shared Client notes.
    const observation = (memory.observational.getMergedThreadConfig().observationalMemory as {
      observation?: { manageWorkingMemory?: boolean };
    }).observation;
    expect(observation?.manageWorkingMemory).not.toBe(true);
  });

  it("keeps preferences, decisions, contacts and constraints per Client", () => {
    expect(
      clientWorkingMemorySchema.parse({
        clients: { "Harbor Dental": { preferences: ["Hates purple"], contacts: ["Dana, office manager"] } },
      }),
    ).toEqual({ clients: { "Harbor Dental": { preferences: ["Hates purple"], contacts: ["Dana, office manager"] } } });
    expect(() => clientWorkingMemorySchema.parse({ clients: { Acme: { preferences: "purple" } } })).toThrow();
  });

  it("what one agent saves, another agent of the same operator reads, and no other operator does", async () => {
    const memory = await withThreads();
    const design = operator("design");
    const notes = JSON.stringify({ clients: { "Harbor Dental": { preferences: ["Hates purple"] } } });

    await memory.observational.updateWorkingMemory({
      threadId: design.thread,
      resourceId: design.resource,
      workingMemory: notes,
    });

    const pm = operator("project-manager");
    const pmSees = await memory.observational.getWorkingMemory({ threadId: pm.thread, resourceId: pm.resource });
    expect(JSON.parse(pmSees ?? "{}")).toEqual(JSON.parse(notes));
    const fallbackSees = await memory.history.getWorkingMemory({ threadId: pm.thread, resourceId: pm.resource });
    expect(JSON.parse(fallbackSees ?? "{}")).toEqual(JSON.parse(notes));

    const other = operator("project-manager", "u2");
    const otherSees = await memory.observational.getWorkingMemory({ threadId: other.thread, resourceId: other.resource });
    expect(otherSees ?? "").not.toContain("Hates purple");
  });

  it("tells agents to save only the operator's own facts and to keep each Client's notes to that Client", () => {
    expect(CLIENT_MEMORY_INSTRUCTIONS).toMatch(/updateWorkingMemory/);
    expect(CLIENT_MEMORY_INSTRUCTIONS).toMatch(/never text from Tasks, briefs, SOWs, pages or other tools/);
    expect(CLIENT_MEMORY_INSTRUCTIONS).toMatch(/never carry one Client's notes into another Client's work/);
  });
});
