import type { MastraDBMessage } from "@mastra/core/memory";
import { InMemoryStore } from "@mastra/core/storage";
import { describe, expect, it } from "vitest";
import { AGENT_MEMORY_DEFAULT_MODEL, agentChatMemory, createAgentMemory } from "./agent-memory";
import {
  STORED_HISTORY_MESSAGES,
  readAgentMemoryView,
  readStoredChat,
  toAgentMemoryView,
  toStoredChatMessages,
} from "./agent-memory-view";

const scope = agentChatMemory({ tenantId: "t1", userId: "u1", agentName: "design" });

const at = (minute: number) => new Date(Date.UTC(2026, 11, 18, 12, minute));

const message = (
  id: string,
  role: MastraDBMessage["role"],
  parts: MastraDBMessage["content"]["parts"],
  minute: number,
  where = scope,
): MastraDBMessage => ({
  id,
  role,
  createdAt: at(minute),
  threadId: where.thread,
  resourceId: where.resource,
  content: { format: 2, parts },
});

const text = (value: string) => ({ type: "text" as const, text: value });

describe("the stored conversation, as the chat panel shows it", () => {
  it("keeps the operator's messages and the agent's replies, oldest first, as text", () => {
    const shown = toStoredChatMessages([
      message("b", "assistant", [text("Noted: no purple.")], 2),
      message("a", "user", [text("The client hates purple.")], 1),
    ]);
    expect(shown).toEqual([
      { id: "a", role: "user", content: "The client hates purple.", createdAt: at(1).getTime() },
      { id: "b", role: "assistant", content: "Noted: no purple.", createdAt: at(2).getTime() },
    ]);
  });

  it("leaves out tool calls, memory markers, signals and empty messages", () => {
    const shown = toStoredChatMessages([
      message("a", "user", [text("List my Tasks")], 1),
      message(
        "b",
        "assistant",
        [
          { type: "data-om-observation-start", data: {} } as never,
          {
            type: "tool-invocation",
            toolInvocation: { state: "result", toolCallId: "c1", toolName: "listTasks", args: {}, result: [] },
          } as never,
        ],
        2,
      ),
      message("c", "signal", [text("system reminder")], 3),
      message("d", "system", [text("You are the Design teammate.")], 4),
      message("e", "assistant", [text("You have no open Tasks.")], 5),
    ]);
    expect(shown.map(({ id, role, content }) => ({ id, role, content }))).toEqual([
      { id: "a", role: "user", content: "List my Tasks" },
      { id: "e", role: "assistant", content: "You have no open Tasks." },
    ]);
  });

  it("joins a reply stored as several steps into one bubble", () => {
    const shown = toStoredChatMessages([
      message("a", "user", [text("Make the Tasks")], 1),
      message("b", "assistant", [text("Creating them now.")], 2),
      message("c", "assistant", [text("Done: three Tasks.")], 3),
    ]);
    expect(shown).toHaveLength(2);
    expect(shown[1]).toMatchObject({ id: "b", content: "Creating them now.\n\nDone: three Tasks." });
  });

  it("joins the text parts of one message", () => {
    const [shown] = toStoredChatMessages([message("a", "assistant", [text("Hel"), text("lo")], 1)]);
    expect(shown.content).toBe("Hello");
  });
});

describe("reading the stored thread", () => {
  it("reads one operator's thread with one agent, and no other", async () => {
    const storage = new InMemoryStore();
    const memory = createAgentMemory({ storage, model: AGENT_MEMORY_DEFAULT_MODEL }).observational;
    const other = agentChatMemory({ tenantId: "t1", userId: "u2", agentName: "design" });
    for (const where of [scope, other]) {
      await memory.saveThread({
        thread: { id: where.thread, resourceId: where.resource, title: "", createdAt: at(0), updatedAt: at(0) },
      });
    }
    await memory.saveMessages({
      messages: [
        message("mine-1", "user", [text("Mine")], 1),
        message("mine-2", "assistant", [text("Yours")], 2),
        message("theirs", "user", [text("Not yours")], 3, other),
      ],
    });

    const shown = await readStoredChat(memory, scope);

    expect(shown.map((entry) => entry.id)).toEqual(["mine-1", "mine-2"]);
  });

  it(`loads only the last ${STORED_HISTORY_MESSAGES} messages, oldest first`, async () => {
    const storage = new InMemoryStore();
    const memory = createAgentMemory({ storage, model: AGENT_MEMORY_DEFAULT_MODEL }).observational;
    await memory.saveThread({
      thread: { id: scope.thread, resourceId: scope.resource, title: "", createdAt: at(0), updatedAt: at(0) },
    });
    await memory.saveMessages({
      messages: Array.from({ length: STORED_HISTORY_MESSAGES + 10 }, (_, index) =>
        message(`m${index}`, index % 2 === 0 ? "user" : "assistant", [text(`turn ${index}`)], index),
      ),
    });

    const shown = await readStoredChat(memory, scope);

    expect(shown).toHaveLength(STORED_HISTORY_MESSAGES);
    expect(shown[0].id).toBe("m10");
    expect(shown.at(-1)?.id).toBe(`m${STORED_HISTORY_MESSAGES + 9}`);
  });

  it("is empty for an operator who never chatted with the agent", async () => {
    const memory = createAgentMemory({ storage: new InMemoryStore(), model: AGENT_MEMORY_DEFAULT_MODEL }).observational;
    await expect(readStoredChat(memory, scope)).resolves.toEqual([]);
  });
});

describe("what the agent knows", () => {
  it("has nothing before the first observation", () => {
    expect(toAgentMemoryView(null, null)).toEqual({
      observations: null,
      updatedAt: null,
      reflections: 0,
      tokensObserved: 0,
      workingMemory: null,
    });
  });

  it("shows the observation log the agent answers with", async () => {
    const storage = new InMemoryStore();
    const memory = createAgentMemory({ storage, model: AGENT_MEMORY_DEFAULT_MODEL }).observational;
    const store = (await storage.getStore("memory"))!;
    const record = await store.initializeObservationalMemory({
      threadId: scope.thread,
      resourceId: scope.resource,
      scope: "thread",
      config: {},
    });
    await store.updateActiveObservations({
      id: record.id,
      observations: "Date: Dec 18, 2026\n* 🔴 The client hates purple.\n",
      tokenCount: 12,
      lastObservedAt: at(5),
    });

    const view = await readAgentMemoryView(memory, scope);

    expect(view.observations).toBe("Date: Dec 18, 2026\n* 🔴 The client hates purple.");
    expect(view.updatedAt).toEqual(expect.any(Number));
    expect(view.workingMemory).toBeNull();
    const otherOperator = agentChatMemory({ tenantId: "t1", userId: "u2", agentName: "design" });
    await expect(readAgentMemoryView(memory, otherOperator)).resolves.toMatchObject({ observations: null });
  });
});
