import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { ChatMessage } from "./agent-chat";
import { ChatMarkdown, parseBlocks } from "./chat-markdown";
import {
  SAVED_MESSAGES,
  chatStorageKey,
  loadConversation,
  retryPlan,
  saveConversation,
} from "./chat-panel";

const memoryStorage = () => {
  const items = new Map<string, string>();
  return {
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => void items.set(key, value),
    removeItem: (key: string) => void items.delete(key),
    items,
  };
};

const msg = (id: string, role: ChatMessage["role"], content: string, state: ChatMessage["state"] = "complete"): ChatMessage =>
  ({ id, role, content, state });

describe("the saved conversation", () => {
  it("comes back after a reload", () => {
    const storage = memoryStorage();
    const messages = [msg("a", "user", "find Paul Weezy Desgin"), msg("b", "assistant", "Found it.")];

    saveConversation(storage, "k", messages);

    expect(loadConversation(storage, "k")).toEqual(messages);
  });

  it("brings back a reply that was mid-stream as incomplete, and drops an empty one", () => {
    const storage = memoryStorage();
    storage.setItem("k", JSON.stringify([
      msg("a", "user", "hi"),
      msg("b", "assistant", "Half a", "streaming"),
      msg("c", "assistant", "", "streaming"),
    ]));

    expect(loadConversation(storage, "k")).toEqual([
      msg("a", "user", "hi"),
      msg("b", "assistant", "Half a", "incomplete"),
    ]);
  });

  it("ignores damaged or foreign data", () => {
    const storage = memoryStorage();
    storage.setItem("k", "{not json");
    expect(loadConversation(storage, "k")).toEqual([]);
    storage.setItem("k", JSON.stringify([{ id: 1 }, msg("a", "user", "ok")]));
    expect(loadConversation(storage, "k")).toEqual([msg("a", "user", "ok")]);
    expect(loadConversation(null, "k")).toEqual([]);
  });

  it("keeps at most the last messages and clears on a new chat", () => {
    const storage = memoryStorage();
    const many = Array.from({ length: SAVED_MESSAGES + 5 }, (_, i) => msg(`m${i}`, "user", `${i}`));

    saveConversation(storage, "k", many);
    expect(loadConversation(storage, "k")).toHaveLength(SAVED_MESSAGES);

    saveConversation(storage, "k", []);
    expect(storage.items.has("k")).toBe(false);
  });

  it("survives a storage that refuses writes", () => {
    const storage = { ...memoryStorage(), setItem: () => { throw new Error("QuotaExceeded"); } };
    expect(() => saveConversation(storage, "k", [msg("a", "user", "hi")])).not.toThrow();
  });
});

describe("trying again", () => {
  it("resends the last message with the turns before it and drops the failed reply", () => {
    const messages = [
      msg("a", "user", "find Paul Weezy Desgin"),
      msg("b", "assistant", "Found Brand refresh."),
      msg("c", "user", "create the tasks from the brief"),
      msg("d", "assistant", "Creating", "incomplete"),
    ];

    expect(retryPlan(messages)).toEqual({
      message: "create the tasks from the brief",
      history: [
        { role: "user", content: "find Paul Weezy Desgin" },
        { role: "assistant", content: "Found Brand refresh." },
      ],
      kept: messages.slice(0, 3),
    });
  });

  it("has nothing to resend in an empty conversation", () => {
    expect(retryPlan([])).toBeNull();
  });
});

describe("chat Markdown", () => {
  const html = (text: string) => renderToStaticMarkup(createElement(ChatMarkdown, { text }));

  it("keeps a numbered list together across blank lines and nested details", () => {
    const blocks = parseBlocks("1. **Logo**\n   - Status: To Do\n\n2. **Colors**\n   - Status: To Do");
    expect(blocks).toHaveLength(1);
    expect(blocks[0]).toMatchObject({ kind: "list", ordered: true, items: [["**Logo**", "- Status: To Do"], ["**Colors**", "- Status: To Do"]] });
  });

  it("renders code, links and headings without injecting HTML", () => {
    const out = html("### Done\nSee [the Project](/dashboard/projects/1) and `6b217e`.\n<script>alert(1)</script>");
    expect(out).toContain('href="/dashboard/projects/1"');
    expect(out).toContain("<code");
    expect(out).not.toContain("<script>");
    expect(out).toContain("&lt;script&gt;");
  });

  it("does not link javascript: URLs", () => {
    expect(html("[x](javascript:alert(1))")).not.toContain("href");
  });
});

describe("where a conversation is saved", () => {
  it("is separate for each signed-in user", () => {
    expect(chatStorageKey("user-a", "project-manager")).not.toBe(
      chatStorageKey("user-b", "project-manager"),
    );
  });
});
