"use client";

import { ChatMarkdown } from "./chat-markdown";

export type ChatMessage = {
  id: string;
  role: "user" | "assistant";
  content: string;
  // Only a reply streams; "incomplete" is a reply whose stream was cut off part-way,
  // "stopped" one the operator stopped with the Stop button.
  state: "streaming" | "complete" | "incomplete" | "stopped";
  /** When the message was written, in ms since the epoch. */
  createdAt?: number;
};

export const createId = () =>
  typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : `msg-${Date.now()}`;

export const CHAT_NOT_SENT_MESSAGE =
  "The message did not reach AgencyOS. Check your connection and try again.";
export const CHAT_CUT_OFF_MESSAGE =
  "The reply stopped part-way because the AI model call failed. Try again.";
export const chatServerError = (status: number) =>
  `The message was not answered: the server answered with an error (HTTP ${status}). Try again.`;
export const NO_REPLY_TEXT = "(No reply)";
export const INCOMPLETE_REPLY_TEXT = "Incomplete: the reply stopped here.";
export const STOPPED_REPLY_TEXT = "You stopped this reply.";

const isAbort = (error: unknown) =>
  error instanceof DOMException && error.name === "AbortError";

type UpdateMessages = (update: (prev: ChatMessage[]) => ChatMessage[]) => void;

/** The most earlier turns sent with a message; the server refuses more. */
const HISTORY_TURNS = 20;
const HISTORY_CHARS = 8000;

/** The finished turns before a new message, so the agent can follow up on them. */
export const chatHistory = (messages: ChatMessage[]) =>
  messages
    .filter((entry) => entry.state === "complete" && entry.content.trim())
    .slice(-HISTORY_TURNS)
    .map(({ role, content }) => ({
      role,
      content: content.trim().slice(0, HISTORY_CHARS),
    }));

/**
 * Sends one message and streams the reply into the bubble `assistantId`.
 * Resolves with the error to show, or null; it never throws. Aborting `signal`
 * stops the reply where it is and is not an error.
 */
export const sendChatTurn = async ({
  url,
  message,
  history = [],
  assistantId,
  setMessages,
  signal,
}: {
  url: string;
  message: string;
  history?: { role: ChatMessage["role"]; content: string }[];
  assistantId: string;
  setMessages: UpdateMessages;
  signal?: AbortSignal;
}): Promise<string | null> => {
  const update = (change: Partial<ChatMessage>) =>
    setMessages((prev) =>
      prev.map((entry) =>
        entry.id === assistantId ? { ...entry, ...change } : entry,
      ),
    );
  const removeReply = () =>
    setMessages((prev) => prev.filter((entry) => entry.id !== assistantId));

  let response: Response;
  try {
    response = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-correlation-id": createId(),
      },
      body: JSON.stringify(
        history.length > 0
          ? { message, stream: true, history }
          : { message, stream: true },
      ),
      ...(signal ? { signal } : {}),
    });
  } catch (error) {
    removeReply();
    return isAbort(error) ? null : CHAT_NOT_SENT_MESSAGE;
  }

  if (!response.ok) {
    // A proxy in front of the app can answer with an HTML page instead of the app's JSON.
    const body = (await response.json().catch(() => null)) as {
      error?: unknown;
    } | null;
    removeReply();
    if (body === null) {
      return chatServerError(response.status);
    }
    return typeof body.error === "string" && body.error
      ? body.error
      : "Chat request failed";
  }

  if (!response.body) {
    removeReply();
    return "No response stream";
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let replyText = "";
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      replyText += decoder.decode(value, { stream: true });
      update({ content: replyText });
    }
  } catch (error) {
    if (isAbort(error) || signal?.aborted) {
      if (replyText) {
        update({ state: "stopped" });
      } else {
        removeReply();
      }
      return null;
    }
    // The browser's own text ("network error", "Load failed") says nothing to the operator.
    if (replyText) {
      update({ state: "incomplete" });
    } else {
      removeReply();
    }
    return CHAT_CUT_OFF_MESSAGE;
  }

  update({ state: "complete" });
  return null;
};

const TypingDots = () => (
  <span className="inline-flex items-center gap-1 py-1" aria-label="Thinking">
    <span className="sr-only">…</span>
    {[0, 150, 300].map((delay) => (
      <span
        key={delay}
        aria-hidden="true"
        className="size-1.5 animate-bounce rounded-full bg-slate-400"
        style={{ animationDelay: `${delay}ms` }}
      />
    ))}
  </span>
);

export const ChatMessageText = ({ message }: { message: ChatMessage }) => (
  <>
    <div className="mt-1">
      {message.content ? (
        message.role === "assistant" ? (
          <ChatMarkdown text={message.content} />
        ) : (
          <p className="whitespace-pre-wrap break-words">{message.content}</p>
        )
      ) : message.state === "streaming" ? (
        <TypingDots />
      ) : (
        <p>{NO_REPLY_TEXT}</p>
      )}
    </div>
    {message.state === "incomplete" ? (
      <p className="mt-1 text-xs font-medium text-slate-600">
        {INCOMPLETE_REPLY_TEXT}
      </p>
    ) : null}
    {message.state === "stopped" ? (
      <p className="mt-1 text-xs font-medium text-slate-600">
        {STOPPED_REPLY_TEXT}
      </p>
    ) : null}
  </>
);
