"use client";

import { useId, useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import {
  ChatMessageText,
  chatHistory,
  createId,
  sendChatTurn,
  type ChatMessage,
} from "../agent-chat";

export const ProjectManagerChat = () => {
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
          url: "/api/agents/project-manager/chat",
          message,
          history,
          assistantId,
          setMessages,
        }),
      );
    });
  };

  return (
    <section className="flex min-h-[28rem] flex-col gap-4 rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
      <div
        role="log"
        aria-label="Conversation with the Project Manager"
        // The reply streams in piece by piece: hold announcements until it is complete.
        aria-busy={isPending}
        className="flex-1 space-y-3 overflow-y-auto"
      >
        {messages.length === 0 ? (
          <p className="text-sm text-slate-500">
            Ask the Project Manager to list or create Tasks. It orchestrates
            only — it will not execute deliverable work.
          </p>
        ) : (
          messages.map((entry) => (
            <div
              key={entry.id}
              className={
                entry.role === "user"
                  ? "ml-8 rounded-lg bg-teal-50 px-3 py-2 text-sm text-slate-900"
                  : "mr-8 rounded-lg bg-slate-50 px-3 py-2 text-sm text-slate-800"
              }
            >
              <p className="text-xs font-medium uppercase tracking-wide text-slate-500">
                {entry.role === "user" ? "You" : "Project Manager"}
              </p>
              <ChatMessageText message={entry} />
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
          Message the Project Manager
        </label>
        <div className="flex gap-2">
          <input
            id={inputId}
            value={input}
            onChange={(event) => setInput(event.target.value)}
            placeholder="Message the Project Manager…"
            className="h-9 min-w-0 flex-1 rounded-lg border border-slate-300 px-3 text-sm outline-none focus:border-teal-700"
            readOnly={isPending}
          />
          <Button
            type="submit"
            disabled={isPending || input.trim().length === 0}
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
