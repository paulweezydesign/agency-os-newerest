import type { MastraDBMessage } from "@mastra/core/memory";
import { InMemoryStore } from "@mastra/core/storage";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AuthSession } from "@/lib/auth/session-context";
import { AGENT_MEMORY_DEFAULT_MODEL, agentChatMemory, createAgentMemory } from "./agent-memory";
import {
  AGENT_MEMORY_UNAVAILABLE,
  handleAgentHistory,
  handleAgentMemoryView,
  isMemoryAgentName,
} from "./agent-memory-api";

const operator: AuthSession = { user: { id: "u1", role: "admin", tenantId: "t1" } };

const withThread = async () => {
  const memory = createAgentMemory({ storage: new InMemoryStore(), model: AGENT_MEMORY_DEFAULT_MODEL }).observational;
  const scope = agentChatMemory({ tenantId: "t1", userId: "u1", agentName: "design" });
  const createdAt = new Date(Date.UTC(2026, 11, 18, 12, 0));
  await memory.saveThread({
    thread: { id: scope.thread, resourceId: scope.resource, title: "", createdAt, updatedAt: createdAt },
  });
  const message: MastraDBMessage = {
    id: "m1",
    role: "user",
    createdAt,
    threadId: scope.thread,
    resourceId: scope.resource,
    content: { format: 2, parts: [{ type: "text", text: "The client hates purple." }] },
  };
  await memory.saveMessages({ messages: [message] });
  return memory;
};

afterEach(() => {
  vi.restoreAllMocks();
});

describe("which agents have memory to read", () => {
  it("names the Project Manager, the seed teammates and spawned teammates", () => {
    expect(isMemoryAgentName("project-manager")).toBe(true);
    expect(isMemoryAgentName("design")).toBe(true);
    expect(isMemoryAgentName("spawned:4f9c2d1e-0b7a-4c55-9e12-3a6b8d7f0c21")).toBe(true);
    expect(isMemoryAgentName("spawned:64f1a2b3c4d5e6f708192a3b")).toBe(true);
  });

  it("refuses anything else", () => {
    for (const name of ["", "pm", "spawned:", "spawned:a/b", "spawned:a:b", `spawned:${"a".repeat(65)}`]) {
      expect(isMemoryAgentName(name)).toBe(false);
    }
  });
});

describe("GET history", () => {
  it("returns the operator's stored conversation with the agent", async () => {
    const memory = await withThread();
    const result = await handleAgentHistory({ session: operator, agentName: "design", loadMemory: async () => memory });
    expect(result.status).toBe(200);
    expect(result.body).toMatchObject({
      enabled: true,
      messages: [{ id: "m1", role: "user", content: "The client hates purple." }],
    });
  });

  it("reads another operator's thread as empty, never theirs", async () => {
    const memory = await withThread();
    const result = await handleAgentHistory({
      session: { user: { id: "u2", role: "admin", tenantId: "t1" } },
      agentName: "design",
      loadMemory: async () => memory,
    });
    expect(result.body).toEqual({ enabled: true, messages: [] });
  });

  it("says memory is off when there is none, so the browser keeps its own copy", async () => {
    const result = await handleAgentHistory({ session: operator, agentName: "design", loadMemory: async () => null });
    expect(result).toEqual({ status: 200, body: { enabled: false } });
  });

  it("answers 503 and logs only the error class when memory can't be reached", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const failure = Object.assign(new Error("connect failed: mongodb+srv://user:secret@host"), { name: "MongoServerSelectionError" });
    const result = await handleAgentHistory({
      session: operator,
      agentName: "design",
      loadMemory: async () => { throw failure; },
    });
    expect(result).toEqual({ status: 503, body: { error: AGENT_MEMORY_UNAVAILABLE } });
    expect(log).toHaveBeenCalledWith("[agents] reading agent history failed: MongoServerSelectionError");
    expect(JSON.stringify(log.mock.calls)).not.toContain("secret");
  });
});

describe("GET memory", () => {
  it("is empty before the agent has observed anything", async () => {
    const memory = await withThread();
    const result = await handleAgentMemoryView({ session: operator, agentName: "design", loadMemory: async () => memory });
    expect(result).toEqual({
      status: 200,
      body: { enabled: true, observations: null, updatedAt: null, reflections: 0, tokensObserved: 0, workingMemory: null },
    });
  });

  it("refuses a Client before memory is loaded", async () => {
    const loadMemory = vi.fn(async () => null);
    const result = await handleAgentMemoryView({
      session: { user: { id: "c1", role: "client", tenantId: "t1" } },
      agentName: "design",
      loadMemory,
    });
    expect(result.status).toBe(403);
    expect(loadMemory).not.toHaveBeenCalled();
  });
});
