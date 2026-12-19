import { InMemoryStore } from "@mastra/core/storage";
import { describe, expect, it } from "vitest";
import { AGENT_MEMORY_DEFAULT_MODEL, agentChatMemory, createAgentMemory } from "@/lib/agents/agent-memory";
import { JOB_CLIENT_NOTES_MAX_CHARS, clientNameKey, clientNotesFor, createMemoryClientNotesReader } from "./client-notes-for-job";

const stored = JSON.stringify({
  clients: {
    "Harbor Dental": {
      preferences: ["Hates purple", "  "],
      decisions: [],
      contacts: ["Dana, office manager"],
      constraints: ["Launch before March 1"],
    },
    "Harbor Dental Group": { preferences: ["Wants a blog"] },
    "Acme Bakery": { preferences: ["Loves pastel"] },
  },
});

describe("the Client notes a job starts from", () => {
  it("are only the Project's Client's notes, as plain text by field", () => {
    expect(clientNotesFor(stored, "Harbor Dental")).toBe(
      "Preferences:\n- Hates purple\n\nContacts:\n- Dana, office manager\n\nConstraints:\n- Launch before March 1",
    );
  });

  it("match the name whatever the case, spacing or punctuation, but never a near name", () => {
    expect(clientNameKey("  harbor-dental ")).toBe("harbor dental");
    expect(clientNotesFor(stored, "HARBOR  dental.")).toContain("Hates purple");
    expect(clientNotesFor(stored, "Harbor")).toBeNull();
    expect(clientNotesFor(stored, "Harbor Dental Group")).toBe("Preferences:\n- Wants a blog");
  });

  it("are null when the Client has none, nothing is stored, or the record isn't Client notes", () => {
    expect(clientNotesFor(stored, "Nobody Inc")).toBeNull();
    expect(clientNotesFor(JSON.stringify({ clients: { "Harbor Dental": {} } }), "Harbor Dental")).toBeNull();
    expect(clientNotesFor(null, "Harbor Dental")).toBeNull();
    expect(clientNotesFor("# User Profile", "Harbor Dental")).toBeNull();
    expect(clientNotesFor(stored, "  ")).toBeNull();
  });

  it("are cut to a size a prompt can carry", () => {
    const long = JSON.stringify({ clients: { A: { preferences: Array.from({ length: 50 }, () => "x".repeat(200)) } } });
    expect(clientNotesFor(long, "A")!.length).toBe(JOB_CLIENT_NOTES_MAX_CHARS);
  });
});

describe("reading them from agent memory", () => {
  const at = new Date(Date.UTC(2026, 11, 19, 12, 0));

  const memoryWith = async () => {
    const memory = createAgentMemory({ storage: new InMemoryStore(), model: AGENT_MEMORY_DEFAULT_MODEL }).observational;
    const design = agentChatMemory({ tenantId: "t1", userId: "u1", agentName: "design" });
    await memory.saveThread({
      thread: { id: design.thread, resourceId: design.resource, title: "", createdAt: at, updatedAt: at },
    });
    await memory.updateWorkingMemory({ threadId: design.thread, resourceId: design.resource, workingMemory: stored });
    return memory;
  };

  it("finds what the operator told any agent, under that operator only", async () => {
    const memory = await memoryWith();
    const read = createMemoryClientNotesReader(async () => memory);
    expect(await read({ tenantId: "t1", userId: "u1", clientName: "Harbor Dental" })).toContain("Hates purple");
    expect(await read({ tenantId: "t1", userId: "u2", clientName: "Harbor Dental" })).toBeNull();
    expect(await read({ tenantId: "t2", userId: "u1", clientName: "Harbor Dental" })).toBeNull();
  });

  it("is null when memory is off", async () => {
    const read = createMemoryClientNotesReader(async () => null);
    expect(await read({ tenantId: "t1", userId: "u1", clientName: "Harbor Dental" })).toBeNull();
  });
});
