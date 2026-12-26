import { useCallback, useEffect, useRef, useState } from "react";

import { commitReply, prepareReply, setFeedback } from "@/lib/data";
import type { ChatMessage } from "@/types";

export type { ChatMessage } from "@/types";

/**
 * Chat state for one thread. Replies stream in token by token; the transport will be
 * expo/fetch against the agent server, and this hook keeps that shape.
 */
export const useChatStream = (threadId: string, initialMessages: ChatMessage[] = []) => {
  const [messages, setMessages] = useState<ChatMessage[]>(initialMessages);
  const [streaming, setStreaming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setInterval> | null>(null);
  const pending = useRef<{ threadId: string; reply: ChatMessage } | null>(null);

  useEffect(() => {
    setMessages(initialMessages);
  }, [initialMessages]);

  const stopTimer = useCallback(() => {
    if (timer.current) clearInterval(timer.current);
    timer.current = null;
  }, []);

  useEffect(() => stopTimer, [stopTimer]);

  const streamReply = useCallback(
    (targetThreadId: string, reply: ChatMessage) => {
      const words = reply.text.split(" ");
      let shown = 0;
      setStreaming(true);
      setMessages((current) => [...current, { ...reply, text: "", citations: [], scores: [] }]);
      timer.current = setInterval(() => {
        shown += 4;
        const done = shown >= words.length;
        const text = words.slice(0, shown).join(" ");
        setMessages((current) =>
          current.map((m) =>
            m.id === reply.id ? { ...reply, text, citations: done ? reply.citations : [], scores: done ? reply.scores : [] } : m,
          ),
        );
        if (done) {
          stopTimer();
          setStreaming(false);
          void commitReply(targetThreadId, reply);
          pending.current = null;
        }
      }, 60);
    },
    [stopTimer],
  );

  const send = useCallback(
    async (text: string) => {
      if (!text.trim() || streaming) return;
      setError(null);
      setNotice(null);
      const optimistic: ChatMessage = { id: `local-${Date.now()}`, role: "user", text, citations: [], scores: [], feedback: null };
      setMessages((current) => [...current, optimistic]);
      try {
        const reply = await prepareReply(threadId, text);
        pending.current = { threadId, reply };
        streamReply(threadId, reply);
      } catch {
        setError("The reply could not be sent. Your message is still here.");
        setMessages((current) => current.map((m) => (m.id === optimistic.id ? { ...m, failed: true } : m)));
      }
    },
    [streaming, threadId, streamReply],
  );

  const stop = useCallback(() => {
    stopTimer();
    setStreaming(false);
    const partial = pending.current;
    pending.current = null;
    setMessages((current) => current.filter((m) => m.id !== partial?.reply.id));
  }, [stopTimer]);

  const retry = useCallback(
    (text: string) => {
      setMessages((current) => current.filter((m) => !m.failed));
      void send(text);
    },
    [send],
  );

  const feedback = useCallback(
    async (messageId: string, value: "up" | "down") => {
      setMessages((current) => current.map((m) => (m.id === messageId ? { ...m, feedback: value } : m)));
      await setFeedback(threadId, messageId, value);
      if (value === "down") setNotice("Saved to the chat feedback dataset.");
    },
    [threadId],
  );

  return { threadId, messages, setMessages, streaming, setStreaming, error, notice, send, stop, retry, feedback };
};
