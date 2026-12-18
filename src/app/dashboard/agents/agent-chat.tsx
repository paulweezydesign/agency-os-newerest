"use client";

import { useId, useState, useTransition } from "react";
import { Button } from "@/components/ui/button";

export type ChatMessage = {
  id: string;
  role: "user" | "assistant";
  content: string;
  // Only a reply streams; "incomplete" is a reply whose stream was cut off part-way.
  state: "streaming" | "complete" | "incomplete";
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

type UpdateMessages = (update: (prev: ChatMessage[]) => ChatMessage[]) => void;

/**
 * Sends one message and streams the reply into the bubble `assistantId`.
 * Resolves with the error to show, or null; it never throws.
 */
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

export const sendChatTurn = async ({
  url,
  message,
  history = [],
  assistantId,
  setMessages,
}: {
  url: string;
  message: string;
  history?: { role: ChatMessage["role"]; content: string }[];
  assistantId: string;
  setMessages: UpdateMessages;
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
    });
  } catch {
    removeReply();
    return CHAT_NOT_SENT_MESSAGE;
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
  } catch {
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

export const ChatMessageText = ({ message }: { message: ChatMessage }) => (
  <>
    <p className="mt-1 whitespace-pre-wrap">
      {message.content ||
        (message.state === "streaming" ? "…" : NO_REPLY_TEXT)}
    </p>
    {message.state === "incomplete" ? (
      <p className="mt-1 text-xs font-medium text-slate-600">
        {INCOMPLETE_REPLY_TEXT}
      </p>
    ) : null}
  </>
);

type AgentChatProps = {
  agentName: string;
};

export const AgentChat = ({ agentName }: AgentChatProps) => {
  const inputId = useId();
  const [input, setInput] = useState("");
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();

  const sendMessage = () => {
    const message = input.trim();
    if (!message || isPending) {
      return;
    }

    const assistantId = createId();
    const history = chatHistory(messages);

    setInput("");
    setError(null);
    setMessages((prev) => [
      ...prev,
      { id: createId(), role: "user", content: message, state: "complete" },
      { id: assistantId, role: "assistant", content: "", state: "streaming" },
    ]);

    startTransition(async () => {
      setError(
        await sendChatTurn({
          url: `/api/agents/${agentName}/chat`,
          message,
          history,
          assistantId,
          setMessages,
        }),
      );
    });
  };

  return (
    <section className="flex flex-col gap-4 rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
      <div
        role="log"
        aria-label={`Conversation with ${agentName}`}
        // The reply streams in piece by piece: hold announcements until it is complete.
        aria-busy={isPending}
        tabIndex={0}
        className="flex max-h-[28rem] min-h-[12rem] flex-col gap-3 overflow-y-auto"
      >
        {messages.length === 0 ? (
          <p className="text-sm text-slate-500">
            Start a conversation with {agentName}.
          </p>
        ) : (
          messages.map((message) => (
            <div
              key={message.id}
              className={
                message.role === "user"
                  ? "ml-8 rounded-lg bg-teal-50 px-3 py-2 text-sm text-teal-950"
                  : "mr-8 rounded-lg bg-slate-50 px-3 py-2 text-sm text-slate-800"
              }
            >
              <p className="text-xs uppercase tracking-wide text-slate-500">
                {message.role}
              </p>
              <ChatMessageText message={message} />
            </div>
          ))
        )}
      </div>
      {error ? <p role="alert" className="text-sm text-red-700">{error}</p> : null}
      <form
        className="flex flex-col gap-1"
        onSubmit={(event) => {
          event.preventDefault();
          sendMessage();
        }}
      >
        <label htmlFor={inputId} className="text-sm text-slate-600">
          Message {agentName}
        </label>
        <div className="flex gap-2">
          <input
            id={inputId}
            value={input}
            onChange={(event) => setInput(event.target.value)}
            placeholder={`Message ${agentName}`}
            className="min-w-0 flex-1 rounded-md border border-slate-300 px-3 py-2 text-sm"
          />
          <Button
            type="submit"
            disabled={isPending}
            focusableWhenDisabled
            className="aria-disabled:opacity-50"
          >
            {isPending ? "Sending…" : "Send"}
          </Button>
        </div>
      </form>
    </section>
  );
};
