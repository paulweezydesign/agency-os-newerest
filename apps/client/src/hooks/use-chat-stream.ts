import { useCallback, useEffect, useRef, useState } from "react";

import { commitExchange, commitFailedMessage, setFeedback } from "@/lib/data";
import { mastraClient } from "@/lib/mastra-client";
import type { ChatMessage } from "@/types";

export type { ChatMessage } from "@/types";

/**
 * Chat state for one thread. The reply streams token by token from the Mastra
 * chat agent over the agent server, and the exchange is committed once the
 * stream finishes. A failed send keeps the user's message so it can be retried.
 */
export const useChatStream = (threadId: string, initialMessages: ChatMessage[] = []) => {
  const [messages, setMessages] = useState<ChatMessage[]>(initialMessages);
  const [streaming, setStreaming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const abort = useRef<AbortController | null>(null);

  useEffect(() => {
    setMessages(initialMessages);
  }, [initialMessages]);

  const send = useCallback(
    async (text: string) => {
      if (!text.trim() || streaming) return;
      setError(null);
      setNotice(null);
      const localId = `local-${Date.now()}`;
      setMessages((current) => [
        ...current,
        { id: localId, role: "user", text, citations: [], scores: [], feedback: null },
      ]);
      setStreaming(true);
      const assistantId = `assistant-${Date.now()}`;
      const controller = new AbortController();
      abort.current = controller;
      let assistant = "";
      const reply = (): ChatMessage => ({
        id: assistantId,
        role: "assistant",
        text: assistant,
        citations: [],
        scores: [],
        feedback: null,
      });
      try {
        const response = await mastraClient.getAgent("chatAgent").stream([{ role: "user", content: text }], {
          abortSignal: controller.signal,
        });
        await response.processDataStream({
          onChunk: (chunk) => {
            // Text arrives as typed chunks carrying a text field (for example
            // text-delta); anything else is ignored.
            const text = typeof chunk === "object" && chunk !== null && "text" in chunk ? String(chunk.text ?? "") : "";
            if (!text) return;
            assistant += text;
            setMessages((current) => {
              const exists = current.some((message) => message.id === assistantId);
              return exists ? current.map((message) => (message.id === assistantId ? reply() : message)) : [...current, reply()];
            });
          },
        });
        await commitExchange(threadId, text, assistant);
      } catch (cause) {
        if (controller.signal.aborted) return;
        const detail = cause instanceof Error && cause.message ? cause.message : "the agent server did not answer";
        setError(`The chat agent could not answer: ${detail}`);
        void commitFailedMessage(threadId, text);
      } finally {
        abort.current = null;
        setStreaming(false);
      }
    },
    [streaming, threadId],
  );

  const stop = useCallback(() => {
    abort.current?.abort();
    abort.current = null;
    setStreaming(false);
  }, []);

  const retry = useCallback(
    (text: string) => {
      setMessages((current) => current.filter((message) => !message.failed && message.text !== text));
      void send(text);
    },
    [send],
  );

  const feedback = useCallback(
    async (messageId: string, value: "up" | "down") => {
      setMessages((current) => current.map((message) => (message.id === messageId ? { ...message, feedback: value } : message)));
      await setFeedback(threadId, messageId, value);
      if (value === "down") setNotice("Saved to the chat feedback dataset.");
    },
    [threadId],
  );

  return { threadId, messages, setMessages, streaming, setStreaming, error, notice, send, stop, retry, feedback };
};
