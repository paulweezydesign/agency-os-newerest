import { readFileSync } from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  CHAT_CUT_OFF_MESSAGE,
  CHAT_NOT_SENT_MESSAGE,
  ChatMessageText,
  chatHistory,
  chatServerError,
  INCOMPLETE_REPLY_TEXT,
  NO_REPLY_TEXT,
  sendChatTurn,
  STOPPED_REPLY_TEXT,
  type ChatMessage,
} from "./agent-chat";
import { AGENT_CHAT_FAILED_MESSAGE } from "@/lib/agents/project-manager-chat-api";

const REPLY_ID = "reply";
const MODEL_MISSING =
  "OpenAI is not connected. Set OPENAI_API_KEY in the server environment.";

// Holds the conversation the way the component's state does.
const conversation = () => {
  let messages: ChatMessage[] = [
    { id: "question", role: "user", content: "List the Tasks.", state: "complete" },
    { id: REPLY_ID, role: "assistant", content: "", state: "streaming" },
  ];
  return {
    setMessages: (update: (prev: ChatMessage[]) => ChatMessage[]) => {
      messages = update(messages);
    },
    reply: () => messages.find((entry) => entry.id === REPLY_ID),
    all: () => messages,
  };
};

// A reply body that sends `chunks`, then ends or, with `failure`, breaks the way a dropped connection does.
const replyStream = (chunks: string[], failure?: Error) => {
  const encoder = new TextEncoder();
  let next = 0;
  return new ReadableStream<Uint8Array>({
    pull: (controller) => {
      if (next < chunks.length) {
        controller.enqueue(encoder.encode(chunks[next++]));
      } else if (failure) {
        controller.error(failure);
      } else {
        controller.close();
      }
    },
  });
};

const answer = (response: Response | Error) => {
  const fetchStub = vi.fn(async () => {
    if (response instanceof Error) throw response;
    return response;
  });
  vi.stubGlobal("fetch", fetchStub);
  return fetchStub;
};

const send = (chat: ReturnType<typeof conversation>, url: string) =>
  sendChatTurn({ url, message: "List the Tasks.", assistantId: REPLY_ID, setMessages: chat.setMessages });

const textOf = (message: ChatMessage) =>
  renderToStaticMarkup(createElement(ChatMessageText, { message }));

describe.each([
  ["agent chat", "/api/agents/tech-lead/chat"],
  ["Project Manager chat", "/api/agents/project-manager/chat"],
])("a %s turn", (_name, url) => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("streams the reply into its bubble and marks it complete", async () => {
    const fetchStub = answer(new Response(replyStream(["Two Tasks ", "are open."])));
    const chat = conversation();

    await expect(send(chat, url)).resolves.toBeNull();

    expect(fetchStub).toHaveBeenCalledWith(url, expect.objectContaining({
      method: "POST",
      body: JSON.stringify({ message: "List the Tasks.", stream: true }),
    }));
    expect(chat.reply()).toMatchObject({ content: "Two Tasks are open.", state: "complete" });
  });

  it("shows the app's message for a refusal and leaves no empty reply bubble", async () => {
    answer(Response.json({ error: MODEL_MISSING }, { status: 503 }));
    const chat = conversation();

    await expect(send(chat, url)).resolves.toBe(MODEL_MISSING);

    expect(chat.reply()).toBeUndefined();
    expect(chat.all()).toHaveLength(1);
  });

  it("shows the fixed message of a model call that failed before any text", async () => {
    answer(Response.json({ error: AGENT_CHAT_FAILED_MESSAGE }, { status: 502 }));
    const chat = conversation();

    await expect(send(chat, url)).resolves.toBe(AGENT_CHAT_FAILED_MESSAGE);

    expect(chat.reply()).toBeUndefined();
  });

  it("names the status of an answer that is not the app's JSON, such as a proxy's 502 page", async () => {
    answer(new Response("<html><body>Bad gateway</body></html>", {
      status: 502,
      headers: { "Content-Type": "text/html" },
    }));
    const chat = conversation();

    const error = await send(chat, url);

    expect(error).toBe(chatServerError(502));
    expect(error).toContain("HTTP 502");
    expect(chat.reply()).toBeUndefined();
  });

  it("says a message did not reach AgencyOS instead of the browser's own text", async () => {
    answer(new TypeError("Failed to fetch"));
    const chat = conversation();

    await expect(send(chat, url)).resolves.toBe(CHAT_NOT_SENT_MESSAGE);

    expect(chat.reply()).toBeUndefined();
  });

  it("keeps the text of a reply cut off part-way, marks it incomplete and says why in its own words", async () => {
    answer(new Response(replyStream(["Two Tasks are"], new TypeError("network error"))));
    const chat = conversation();

    const error = await send(chat, url);

    expect(error).toBe(CHAT_CUT_OFF_MESSAGE);
    expect(error).not.toMatch(/network error|Load failed/);
    expect(chat.reply()).toMatchObject({ content: "Two Tasks are", state: "incomplete" });
    const html = textOf(chat.reply()!);
    expect(html).toContain("Two Tasks are");
    expect(html).toContain(INCOMPLETE_REPLY_TEXT);
  });

  it("drops the bubble of a reply cut off before any text", async () => {
    answer(new Response(replyStream([], new TypeError("Load failed"))));
    const chat = conversation();

    await expect(send(chat, url)).resolves.toBe(CHAT_CUT_OFF_MESSAGE);

    expect(chat.reply()).toBeUndefined();
  });

  it("shows (No reply) in a reply that ended empty without failing", async () => {
    answer(new Response(replyStream([])));
    const chat = conversation();

    await expect(send(chat, url)).resolves.toBeNull();

    expect(chat.reply()).toMatchObject({ content: "", state: "complete" });
    expect(textOf(chat.reply()!)).toContain(NO_REPLY_TEXT);
  });
});

describe("chat history sent with a message", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("keeps finished turns only, trimmed, and at most the last 20", () => {
    const messages: ChatMessage[] = [
      ...Array.from({ length: 22 }, (_, i): ChatMessage => ({
        id: `m${i}`,
        role: i % 2 === 0 ? "user" : "assistant",
        content: ` turn ${i} `,
        state: "complete",
      })),
      { id: "cut", role: "assistant", content: "half", state: "incomplete" },
      { id: "empty", role: "assistant", content: "", state: "complete" },
    ];
    const history = chatHistory(messages);
    expect(history).toHaveLength(20);
    expect(history[0]).toEqual({ role: "user", content: "turn 2" });
    expect(history.at(-1)).toEqual({ role: "assistant", content: "turn 21" });
  });

  it("is posted with the message", async () => {
    const fetchMock = vi.fn(async () => new Response(null, { status: 500 }));
    vi.stubGlobal("fetch", fetchMock);
    const chat = conversation();
    await sendChatTurn({
      url: "/api/agents/project-manager/chat",
      message: "create the tasks from that brief",
      history: [{ role: "user", content: "find Paul Weezy Desgin" }],
      assistantId: REPLY_ID,
      setMessages: chat.setMessages,
    });
    const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(JSON.parse(init.body as string)).toEqual({
      message: "create the tasks from that brief",
      stream: true,
      history: [{ role: "user", content: "find Paul Weezy Desgin" }],
    });
  });
});

describe("the text of a chat message", () => {
  const reply = (content: string, state: ChatMessage["state"]): ChatMessage =>
    ({ id: REPLY_ID, role: "assistant", content, state });

  it("shows an ellipsis while an empty reply is still streaming, not (No reply)", () => {
    const html = textOf(reply("", "streaming"));

    expect(html).toContain("…");
    expect(html).not.toContain(NO_REPLY_TEXT);
  });

  it("marks only a cut-off reply as incomplete", () => {
    expect(textOf(reply("Two Tasks are open.", "complete"))).not.toContain(INCOMPLETE_REPLY_TEXT);
    expect(textOf(reply("Two Tasks are", "streaming"))).not.toContain(INCOMPLETE_REPLY_TEXT);
  });
});

describe("both chat components", () => {
  it.each(["chat-panel.tsx"])(
    "%s sends through the shared turn and shows replies with the shared text",
    (file) => {
      const source = readFileSync(path.join(import.meta.dirname, file), "utf8");

      expect(source).toContain("await sendChatTurn({");
      expect(source).toMatch(/<ChatMessageText message=\{\w+\} \/>/);
    },
  );

  it.each(["chat-panel.tsx", "project-manager/project-manager-chat.tsx"])(
    "%s renders the shared ChatPanel",
    (file) => {
      const source = readFileSync(path.join(import.meta.dirname, file), "utf8");

      expect(source).toMatch(/<ChatPanel\b/);
    },
  );
});

describe("stopping a reply", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("keeps the text so far, marks it stopped and shows no error", async () => {
    const controller = new AbortController();
    const encoder = new TextEncoder();
    let sent = false;
    const body = new ReadableStream<Uint8Array>({
      pull: (stream) => {
        if (!sent) {
          sent = true;
          stream.enqueue(encoder.encode("Two Tasks"));
          return;
        }
        controller.abort();
        stream.error(new DOMException("aborted", "AbortError"));
      },
    });
    answer(new Response(body));
    const chat = conversation();

    const error = await sendChatTurn({
      url: "/api/agents/project-manager/chat",
      message: "List the Tasks.",
      assistantId: REPLY_ID,
      setMessages: chat.setMessages,
      signal: controller.signal,
    });

    expect(error).toBeNull();
    expect(chat.reply()).toMatchObject({ content: "Two Tasks", state: "stopped" });
    expect(textOf(chat.reply()!)).toContain(STOPPED_REPLY_TEXT);
  });

  it("drops the empty bubble when stopped before the reply starts", async () => {
    answer(new DOMException("aborted", "AbortError"));
    const chat = conversation();

    await expect(send(chat, "/api/agents/project-manager/chat")).resolves.toBeNull();
    expect(chat.reply()).toBeUndefined();
  });
});

describe("a reply's formatting", () => {
  it("renders the agent's Markdown as lists and bold text, not raw asterisks", () => {
    const html = textOf({
      id: REPLY_ID,
      role: "assistant",
      state: "complete",
      content: "Created:\n\n1. **Logo Refresh**: primary mark\n2. **Typography**\n   - Description: web and print",
    });

    expect(html).toContain("<ol");
    expect(html).toContain("<strong");
    expect(html).toContain("Logo Refresh");
    expect(html).not.toContain("**");
  });

  it("leaves the operator's own message as typed", () => {
    const html = textOf({ id: "q", role: "user", state: "complete", content: "**not bold**" });

    expect(html).toContain("**not bold**");
  });
});
