import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { ChatMessage } from "./agent-chat";
import { agentChatUrls } from "./chat-panel";
import { MemoryBody, parseClientNotes, parseMemoryView } from "./memory-drawer";
import {
  clearedAtKey,
  loadClearedAt,
  mergeStoredHistory,
  parseStoredHistory,
  saveClearedAt,
} from "./stored-history";

const memoryStorage = () => {
  const items = new Map<string, string>();
  return {
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => void items.set(key, value),
    removeItem: (key: string) => void items.delete(key),
    items,
  };
};

const msg = (
  id: string,
  role: ChatMessage["role"],
  content: string,
  createdAt: number,
  state: ChatMessage["state"] = "complete",
): ChatMessage => ({ id, role, content, state, createdAt });

describe("the stored conversation from the server", () => {
  it("becomes complete chat messages", () => {
    expect(
      parseStoredHistory({
        enabled: true,
        messages: [
          { id: "a", role: "user", content: "hi", createdAt: 1 },
          { id: "b", role: "assistant", content: "hello", createdAt: 2 },
        ],
      }),
    ).toEqual([msg("a", "user", "hi", 1), msg("b", "assistant", "hello", 2)]);
  });

  it("is null when memory is off or the answer is not one", () => {
    expect(parseStoredHistory({ enabled: false })).toBeNull();
    expect(parseStoredHistory({ error: "Unauthorized" })).toBeNull();
    expect(parseStoredHistory(null)).toBeNull();
    expect(parseStoredHistory({ enabled: true, messages: "nope" })).toBeNull();
  });

  it("drops entries that aren't messages", () => {
    expect(
      parseStoredHistory({
        enabled: true,
        messages: [{ id: "a", role: "system", content: "x", createdAt: 1 }, { id: "b" }],
      }),
    ).toEqual([]);
  });
});

describe("what the panel shows once the stored conversation loads", () => {
  const stored = [msg("s1", "user", "The client hates purple.", 100), msg("s2", "assistant", "Noted.", 200)];

  it("shows the stored conversation in place of this browser's copy", () => {
    const local = [msg("l1", "user", "The client hates purple.", 101), msg("l2", "assistant", "Noted.", 199)];
    expect(mergeStoredHistory({ stored, local, clearedAt: 0 })).toEqual(stored);
  });

  it("shows it on a device that has no copy", () => {
    expect(mergeStoredHistory({ stored, local: [], clearedAt: 0 })).toEqual(stored);
  });

  it("keeps this browser's copy while nothing is stored", () => {
    const local = [msg("l1", "user", "Older chat from before memory", 5)];
    expect(mergeStoredHistory({ stored: [], local, clearedAt: 0 })).toEqual(local);
  });

  it("hides what came before New chat in this browser", () => {
    const later = msg("s3", "user", "Next question", 300);
    expect(mergeStoredHistory({ stored: [...stored, later], local: [], clearedAt: 250 })).toEqual([later]);
    expect(mergeStoredHistory({ stored, local: [], clearedAt: 250 })).toEqual([]);
  });

  it("keeps an unfinished last turn so it can be tried again", () => {
    const local = [
      msg("l1", "user", "The client hates purple.", 101),
      msg("l2", "assistant", "Noted.", 199),
      msg("l3", "user", "Draft the brief", 400),
      msg("l4", "assistant", "Drafting", 401, "incomplete"),
    ];
    expect(mergeStoredHistory({ stored, local, clearedAt: 0 })).toEqual([...stored, local[2], local[3]]);
  });

  it("doesn't show an unfinished turn twice when the server stored it", () => {
    const local = [msg("l3", "user", "Draft the brief", 400), msg("l4", "assistant", "", 401, "stopped")];
    const withQuestion = [...stored, msg("s3", "user", "Draft the brief", 300)];
    expect(mergeStoredHistory({ stored: withQuestion, local, clearedAt: 0 })).toEqual(withQuestion);
  });

  it("shows the stored answer, not the cut-off one, when the server saved the reply", () => {
    const answered = [...stored, msg("s3", "user", "Draft the brief", 300), msg("s4", "assistant", "Here is the brief.", 310)];
    const local = [
      msg("l1", "user", "The client hates purple.", 101),
      msg("l2", "assistant", "Noted.", 199),
      msg("l3", "user", "Draft the brief", 400),
      msg("l4", "assistant", "Here is", 401, "incomplete"),
    ];
    expect(mergeStoredHistory({ stored: answered, local, clearedAt: 0 })).toEqual(answered);
  });

  it("drops a cut-off reply that has no question of its own", () => {
    const local = [msg("l4", "assistant", "Here is", 401, "incomplete")];
    expect(mergeStoredHistory({ stored, local, clearedAt: 0 })).toEqual(stored);
  });
});

describe("New chat's marker", () => {
  it("is kept per conversation and read back", () => {
    const storage = memoryStorage();
    saveClearedAt(storage, "agencyos:chat:u1:design", 1234);
    expect(storage.items.get(clearedAtKey("agencyos:chat:u1:design"))).toBe("1234");
    expect(loadClearedAt(storage, "agencyos:chat:u1:design")).toBe(1234);
    expect(loadClearedAt(storage, "agencyos:chat:u1:research")).toBe(0);
  });

  it("reads as never cleared when storage is blocked or holds junk", () => {
    expect(loadClearedAt(null, "k")).toBe(0);
    const storage = memoryStorage();
    storage.setItem(clearedAtKey("k"), "yesterday");
    expect(loadClearedAt(storage, "k")).toBe(0);
  });
});

describe("an agent's chat endpoints", () => {
  it("are the chat, its stored history and its memory", () => {
    expect(agentChatUrls("design")).toEqual({
      url: "/api/agents/design/chat",
      historyUrl: "/api/agents/design/history",
      memoryUrl: "/api/agents/design/memory",
    });
  });

  it("percent-encode a spawned specialist's name", () => {
    expect(agentChatUrls("spawned:abc-1").memoryUrl).toBe("/api/agents/spawned%3Aabc-1/memory");
  });
});

describe("the What I know drawer", () => {
  it("reads the memory route's answer", () => {
    expect(parseMemoryView({ enabled: false })).toEqual({ kind: "off" });
    expect(parseMemoryView({ error: "Forbidden" })).toEqual({ kind: "error" });
    expect(
      parseMemoryView({
        enabled: true,
        observations: "* The client hates purple.",
        updatedAt: 1_766_059_200_000,
        reflections: 1,
        tokensObserved: 21_000,
        workingMemory: null,
      }),
    ).toEqual({
      kind: "ready",
      observations: "* The client hates purple.",
      updatedAt: 1_766_059_200_000,
      reflections: 1,
      tokensObserved: 21_000,
      workingMemory: null,
    });
  });

  it("shows the agent's notes", () => {
    const html = renderToStaticMarkup(
      createElement(MemoryBody, {
        agentLabel: "Design",
        state: parseMemoryView({ enabled: true, observations: "* The client hates purple.", updatedAt: 0, reflections: 0, tokensObserved: 0, workingMemory: null }),
      }),
    );
    expect(html).toContain("The client hates purple.");
    expect(html).toContain("No Client notes yet.");
  });

  it("says plainly when there are no notes yet, or memory is off", () => {
    const empty = renderToStaticMarkup(
      createElement(MemoryBody, { agentLabel: "Design", state: parseMemoryView({ enabled: true }) }),
    );
    expect(empty).toContain("No notes yet.");
    const off = renderToStaticMarkup(createElement(MemoryBody, { agentLabel: "Design", state: { kind: "off" } }));
    expect(off).toContain("Agent memory is off");
  });
});

describe("the shared Client notes", () => {
  const memory = JSON.stringify({
    clients: {
      "Harbor Dental": { preferences: ["Hates purple"], contacts: ["Dana, office manager"], decisions: [] },
      "Acme Bakery": { constraints: ["Launch before March 1"] },
      Empty: {},
    },
  });

  it("lists each Client's notes by field, Clients in name order, empty ones left out", () => {
    expect(parseClientNotes(memory)).toEqual([
      {
        client: "Acme Bakery",
        sections: [{ field: "constraints", label: "Constraints", items: [{ text: "Launch before March 1", index: 0 }] }],
      },
      {
        client: "Harbor Dental",
        sections: [
          { field: "preferences", label: "Preferences", items: [{ text: "Hates purple", index: 0 }] },
          { field: "contacts", label: "Contacts", items: [{ text: "Dana, office manager", index: 0 }] },
        ],
      },
    ]);
  });

  it("keeps each note's place in the stored list, so an edit names the right one", () => {
    const gaps = JSON.stringify({ clients: { A: { decisions: ["", "Weekly calls", "  ", "Net 30"] } } });
    expect(parseClientNotes(gaps)?.[0].sections[0].items).toEqual([
      { text: "Weekly calls", index: 1 },
      { text: "Net 30", index: 3 },
    ]);
  });

  it("is empty before any Client is noted, and null for text of another shape", () => {
    expect(parseClientNotes("{}")).toEqual([]);
    expect(parseClientNotes("# User Profile")).toBeNull();
    expect(parseClientNotes(JSON.stringify({ clients: ["x"] }))).toBeNull();
    expect(parseClientNotes(null)).toBeNull();
  });

  it("shows them in the drawer", () => {
    const html = renderToStaticMarkup(
      createElement(MemoryBody, { agentLabel: "Project Manager", state: parseMemoryView({ enabled: true, workingMemory: memory }) }),
    );
    expect(html).toContain("Harbor Dental");
    expect(html).toContain("Hates purple");
    expect(html).toContain("Client notes, shared by every agent");
    expect(html).not.toContain("Edit note");
    expect(html).toContain("This is a read-only view.");
  });

  it("offers Edit, Delete and Delete all when the operator can change notes", () => {
    const html = renderToStaticMarkup(
      createElement(MemoryBody, {
        agentLabel: "Project Manager",
        state: parseMemoryView({ enabled: true, workingMemory: memory }),
        onChange: async () => null,
      }),
    );
    expect(html).toContain('aria-label="Edit note: Hates purple"');
    expect(html).toContain('aria-label="Delete note: Dana, office manager"');
    expect(html).toContain("Delete all");
    expect(html).toContain("every agent sees the change");
  });
});
