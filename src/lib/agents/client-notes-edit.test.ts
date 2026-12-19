import { InMemoryStore } from "@mastra/core/storage";
import { describe, expect, it } from "vitest";
import type { AuthSession } from "@/lib/auth/session-context";
import { AGENT_MEMORY_DEFAULT_MODEL, agentChatMemory, createAgentMemory } from "./agent-memory";
import { CLIENT_NOTE_CHANGED, handleClientNotesEdit } from "./agent-memory-api";
import {
  applyClientNoteEdit,
  clientNoteEditSchema,
  parseStoredClientNotes,
  saveClientNoteEdit,
} from "./client-notes-edit";

const notes = () => ({
  clients: {
    "Harbor Dental": { preferences: ["Hates purple", "Likes teal"], contacts: ["Dana, office manager"] },
    "Acme Bakery": { constraints: ["Launch before March 1"] },
  },
});

describe("changing one Client note", () => {
  it("replaces the note the panel showed", () => {
    const result = applyClientNoteEdit(notes(), {
      action: "edit",
      client: "Harbor Dental",
      field: "preferences",
      index: 1,
      expected: "Likes teal",
      text: "Likes navy",
    });
    expect(result).toEqual({
      ok: true,
      notes: {
        clients: {
          "Harbor Dental": { preferences: ["Hates purple", "Likes navy"], contacts: ["Dana, office manager"] },
          "Acme Bakery": { constraints: ["Launch before March 1"] },
        },
      },
    });
  });

  it("deletes a note, then the field, then the Client once nothing is left", () => {
    const one = applyClientNoteEdit(notes(), {
      action: "delete",
      client: "Harbor Dental",
      field: "contacts",
      index: 0,
      expected: "Dana, office manager",
    });
    expect(one).toMatchObject({ ok: true });
    if (!one.ok) return;
    expect(one.notes.clients?.["Harbor Dental"]).toEqual({ preferences: ["Hates purple", "Likes teal"] });

    const last = applyClientNoteEdit(notes(), {
      action: "delete",
      client: "Acme Bakery",
      field: "constraints",
      index: 0,
      expected: "Launch before March 1",
    });
    expect(last.ok && last.notes.clients?.["Acme Bakery"]).toBe(undefined);
  });

  it("deletes everything noted about one Client and nothing else", () => {
    const result = applyClientNoteEdit(notes(), { action: "deleteClient", client: "Acme Bakery" });
    expect(result.ok && Object.keys(result.notes.clients ?? {})).toEqual(["Harbor Dental"]);
  });

  it("changes nothing when the note changed since the panel showed it", () => {
    const before = notes();
    expect(
      applyClientNoteEdit(before, {
        action: "delete",
        client: "Harbor Dental",
        field: "preferences",
        index: 0,
        expected: "Hates orange",
      }),
    ).toEqual({ ok: false, reason: "changed" });
    expect(applyClientNoteEdit(before, { action: "deleteClient", client: "Nobody" })).toEqual({
      ok: false,
      reason: "changed",
    });
    expect(before).toEqual(notes());
  });

  it("refuses an empty or overlong note and an unknown field", () => {
    const base = { action: "edit", client: "Acme", field: "preferences", index: 0, expected: "x" };
    expect(clientNoteEditSchema.safeParse({ ...base, text: "   " }).success).toBe(false);
    expect(clientNoteEditSchema.safeParse({ ...base, text: "a".repeat(501) }).success).toBe(false);
    expect(clientNoteEditSchema.safeParse({ ...base, field: "secrets", text: "ok" }).success).toBe(false);
    expect(clientNoteEditSchema.safeParse({ ...base, text: "ok" }).success).toBe(true);
  });

  it("reads nothing from a record it can't parse, and keeps keys it doesn't know", () => {
    expect(parseStoredClientNotes(null)).toEqual({});
    expect(parseStoredClientNotes("# Markdown")).toEqual({});
    expect(parseStoredClientNotes(JSON.stringify({ clients: "x" }))).toEqual({});
    const withExtra = JSON.stringify({ clients: {}, other: 1 });
    expect(parseStoredClientNotes(withExtra)).toEqual({ clients: {}, other: 1 });
  });
});

describe("saving a change", () => {
  const scope = agentChatMemory({ tenantId: "t1", userId: "u1", agentName: "design" });
  const at = new Date(Date.UTC(2026, 11, 18, 12, 0));

  const withNotes = async () => {
    const memory = createAgentMemory({ storage: new InMemoryStore(), model: AGENT_MEMORY_DEFAULT_MODEL }).observational;
    for (const where of [
      scope,
      agentChatMemory({ tenantId: "t1", userId: "u1", agentName: "project-manager" }),
      agentChatMemory({ tenantId: "t1", userId: "u2", agentName: "design" }),
    ]) {
      await memory.saveThread({
        thread: { id: where.thread, resourceId: where.resource, title: "", createdAt: at, updatedAt: at },
      });
    }
    await memory.updateWorkingMemory({
      threadId: scope.thread,
      resourceId: scope.resource,
      workingMemory: JSON.stringify(notes()),
    });
    return memory;
  };

  it("stores the change where every agent of the operator reads it", async () => {
    const memory = await withNotes();
    await saveClientNoteEdit(memory, scope, { action: "deleteClient", client: "Acme Bakery" });
    const pm = agentChatMemory({ tenantId: "t1", userId: "u1", agentName: "project-manager" });
    const stored = await memory.getWorkingMemory({ threadId: pm.thread, resourceId: pm.resource });
    expect(Object.keys(JSON.parse(stored ?? "{}").clients)).toEqual(["Harbor Dental"]);
  });

  it("answers 409 and stores nothing when the note changed", async () => {
    const memory = await withNotes();
    const session: AuthSession = { user: { id: "u1", role: "admin", tenantId: "t1" } };
    const result = await handleClientNotesEdit({
      session,
      agentName: "design",
      loadMemory: async () => memory,
      body: { action: "delete", client: "Harbor Dental", field: "preferences", index: 0, expected: "Hates orange" },
    });
    expect(result).toEqual({ status: 409, body: { error: CLIENT_NOTE_CHANGED } });
    const stored = await memory.getWorkingMemory({ threadId: scope.thread, resourceId: scope.resource });
    expect(JSON.parse(stored ?? "{}")).toEqual(notes());
  });

  it("changes only the signed-in operator's own notes", async () => {
    const memory = await withNotes();
    const other: AuthSession = { user: { id: "u2", role: "admin", tenantId: "t1" } };
    const result = await handleClientNotesEdit({
      session: other,
      agentName: "design",
      loadMemory: async () => memory,
      body: { action: "deleteClient", client: "Acme Bakery" },
    });
    expect(result.status).toBe(409);
    const stored = await memory.getWorkingMemory({ threadId: scope.thread, resourceId: scope.resource });
    expect(JSON.parse(stored ?? "{}")).toEqual(notes());
  });

  it("refuses a malformed change before memory is loaded", async () => {
    let loaded = false;
    const result = await handleClientNotesEdit({
      session: { user: { id: "u1", role: "admin", tenantId: "t1" } },
      agentName: "design",
      loadMemory: async () => {
        loaded = true;
        return null;
      },
      body: { action: "rewrite", client: "Acme" },
    });
    expect(result.status).toBe(400);
    expect(loaded).toBe(false);
  });
});
