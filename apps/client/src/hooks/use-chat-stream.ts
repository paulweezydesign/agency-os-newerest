import { fetch } from "expo/fetch";
import { useCallback, useEffect, useRef, useState } from "react";

import {
  CHAT_AGENT_ID,
  CHAT_RESOURCE_ID,
  createChatThread,
  getErrorMessage,
  isNotFoundError,
  listChatThreads,
  loadChatThread,
  saveNegativeChatFeedback,
} from "@/lib/chat";
import type { ChatMessage, ChatThread } from "@/lib/chat";
import { createChatSseParser } from "@/lib/chat-stream";
import { AGENT_URL } from "@/lib/mastra-client";

export type { ChatMessage } from "@/lib/chat";

type UseChatStreamOptions = {
  onThreadCreated?: (threadId: string) => void;
};

const makeId = (prefix: string) => `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2)}`;

export const useChatStream = (threadId: string, options: UseChatStreamOptions = {}) => {
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [threads, setThreads] = useState<ChatThread[]>([]);
  const [streaming, setStreaming] = useState(false);
  const [loading, setLoading] = useState(threadId !== "new");
  const [threadsLoading, setThreadsLoading] = useState(true);
  const [threadsError, setThreadsError] = useState<string>();
  const [loadError, setLoadError] = useState<string>();
  const [notFound, setNotFound] = useState(false);
  const [currentTitle, setCurrentTitle] = useState(threadId === "new" ? "New chat" : "Chat");
  const [reloadKey, setReloadKey] = useState(0);

  const activeThreadIdRef = useRef<string | null>(null);
  const lastLoadRef = useRef({ threadId: "", reloadKey: -1 });
  const abortRef = useRef<AbortController | null>(null);
  const streamingRef = useRef(false);
  const messagesRef = useRef<ChatMessage[]>([]);
  const onThreadCreatedRef = useRef(options.onThreadCreated);
  onThreadCreatedRef.current = options.onThreadCreated;

  useEffect(() => {
    messagesRef.current = messages;
  }, [messages]);

  useEffect(
    () => () => {
      abortRef.current?.abort();
    },
    [],
  );

  const updateMessage = useCallback((id: string, update: (message: ChatMessage) => ChatMessage) => {
    setMessages((current) => current.map((message) => (message.id === id ? update(message) : message)));
  }, []);

  const loadThreads = useCallback(async () => {
    setThreadsLoading(true);
    setThreadsError(undefined);
    try {
      setThreads(await listChatThreads());
    } catch (error) {
      setThreadsError(getErrorMessage(error, "Threads could not be loaded."));
    } finally {
      setThreadsLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadThreads();
  }, [loadThreads, reloadKey]);

  useEffect(() => {
    if (activeThreadIdRef.current === threadId && lastLoadRef.current.reloadKey === reloadKey) {
      lastLoadRef.current = { threadId, reloadKey };
      return;
    }

    lastLoadRef.current = { threadId, reloadKey };
    activeThreadIdRef.current = threadId;
    abortRef.current?.abort();
    streamingRef.current = false;
    setStreaming(false);
    setMessages([]);
    setNotFound(false);
    setLoadError(undefined);
    setCurrentTitle(threadId === "new" ? "New chat" : "Chat");

    if (threadId === "new") {
      setLoading(false);
      return;
    }

    let cancelled = false;
    setLoading(true);
    void loadChatThread(threadId)
      .then(({ thread, messages: loadedMessages }) => {
        if (cancelled) return;
        setMessages(loadedMessages);
        setCurrentTitle(thread?.title ?? "Chat");
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        if (isNotFoundError(error)) setNotFound(true);
        else setLoadError(getErrorMessage(error, "This conversation could not be loaded."));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [threadId, reloadKey]);

  const updateThreadSnippet = useCallback((id: string, lastMessage: string) => {
    setThreads((current) =>
      current
        .map((thread) =>
          thread.id === id ? { ...thread, lastMessage, updatedAt: new Date().toISOString() } : thread,
        )
        .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt)),
    );
  }, []);

  const sendMessage = useCallback(
    async (rawText: string, retryOf?: string) => {
      if (streamingRef.current) return;
      const retryMessage = retryOf ? messagesRef.current.find((message) => message.id === retryOf) : undefined;
      const question = (retryMessage?.text ?? rawText).trim();
      if (!question) return;

      const userId = retryMessage?.id ?? makeId("user");
      const assistantId = makeId("assistant");
      const controller = new AbortController();
      abortRef.current = controller;
      streamingRef.current = true;
      setStreaming(true);

      setMessages((current) => {
        const withoutPreviousAnswer = retryOf
          ? current.filter((message) => message.replyTo !== retryOf)
          : current;
        const withUser = retryMessage
          ? withoutPreviousAnswer.map((message) =>
              message.id === userId ? { ...message, error: undefined } : message,
            )
          : [
              ...withoutPreviousAnswer,
              { id: userId, role: "user" as const, text: question, citations: [], scores: {} },
            ];
        return [
          ...withUser,
          { id: assistantId, role: "assistant" as const, text: "", citations: [], scores: {}, replyTo: userId },
        ];
      });

      let activeId = activeThreadIdRef.current ?? threadId;
      let createdThreadId: string | undefined;
      let answerText = "";

      try {
        if (activeId === "new") {
          const thread = await createChatThread(question);
          activeId = thread.id;
          createdThreadId = activeId;
          activeThreadIdRef.current = activeId;
          setCurrentTitle(thread.title);
          setThreads((current) => [thread, ...current.filter((item) => item.id !== thread.id)]);
        }

        if (controller.signal.aborted) throw new Error("Stopped");
        const response = await fetch(`${AGENT_URL}/api/agents/${CHAT_AGENT_ID}/stream`, {
          method: "POST",
          headers: { "Content-Type": "application/json", Accept: "text/event-stream" },
          body: JSON.stringify({
            messages: [{ role: "user", content: question }],
            threadId: activeId,
            resourceId: CHAT_RESOURCE_ID,
            runId: makeId("run"),
          }),
          signal: controller.signal,
        });

        if (!response.ok) {
          const detail = await response.text();
          throw new Error(detail || `The agent server returned ${response.status}.`);
        }
        if (!response.body) throw new Error("The agent server returned an empty stream.");

        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        const parser = createChatSseParser((event) => {
          if (event.error) throw new Error(event.error);
          if (event.text) {
            answerText += event.text;
            updateMessage(assistantId, (message) => ({ ...message, text: message.text + event.text }));
          }
          if (event.citations?.length) {
            const citations = event.citations;
            updateMessage(assistantId, (message) => {
              const existingIds = new Set(message.citations.map((citation) => citation.id));
              return {
                ...message,
                citations: [...message.citations, ...citations.filter((citation) => !existingIds.has(citation.id))],
              };
            });
          }
          if (event.scores) {
            const scores = event.scores;
            updateMessage(assistantId, (message) => ({
              ...message,
              scores: { ...message.scores, ...scores },
            }));
          }
        });

        try {
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            parser.push(decoder.decode(value, { stream: true }));
          }
          parser.push(decoder.decode());
          parser.end();
        } finally {
          reader.releaseLock();
        }

        updateThreadSnippet(activeId, answerText.trim() || question);
      } catch (error) {
        const stopped = controller.signal.aborted;
        setMessages((current) =>
          current
            .filter((message) => message.id !== assistantId || message.text.length > 0)
            .map((message) =>
              message.id === userId
                ? {
                    ...message,
                    error: stopped
                      ? undefined
                      : getErrorMessage(error, "The answer could not be sent. Please retry."),
                  }
                : message,
            ),
        );
      } finally {
        if (abortRef.current === controller) abortRef.current = null;
        streamingRef.current = false;
        setStreaming(false);
        if (createdThreadId) onThreadCreatedRef.current?.(createdThreadId);
      }
    },
    [threadId, updateMessage, updateThreadSnippet],
  );

  const stop = useCallback(() => {
    abortRef.current?.abort();
  }, []);

  const retry = useCallback(
    (messageId: string) => {
      void sendMessage("", messageId);
    },
    [sendMessage],
  );

  const rateMessage = useCallback(
    async (messageId: string, rating: "up" | "down") => {
      const messageIndex = messagesRef.current.findIndex((message) => message.id === messageId);
      const message = messagesRef.current[messageIndex];
      if (!message || message.role !== "assistant") return;

      if (rating === "up") {
        updateMessage(messageId, (current) => ({
          ...current,
          feedback: current.feedback === "up" ? undefined : "up",
          feedbackStatus: undefined,
        }));
        return;
      }

      const question = messagesRef.current
        .slice(0, messageIndex)
        .reverse()
        .find((item) => item.role === "user")?.text;
      if (!question) return;

      updateMessage(messageId, (current) => ({ ...current, feedback: "down", feedbackStatus: "saving" }));
      try {
        await saveNegativeChatFeedback({
          threadId: activeThreadIdRef.current ?? threadId,
          messageId,
          question,
          answer: message.text,
        });
        updateMessage(messageId, (current) => ({ ...current, feedbackStatus: "saved" }));
      } catch {
        updateMessage(messageId, (current) => ({ ...current, feedbackStatus: "error" }));
      }
    },
    [threadId, updateMessage],
  );

  const reload = useCallback(() => {
    setReloadKey((current) => current + 1);
  }, []);

  return {
    threadId,
    messages,
    threads,
    streaming,
    loading,
    threadsLoading,
    threadsError,
    loadError,
    notFound,
    currentTitle,
    sendMessage,
    stop,
    retry,
    rateMessage,
    reload,
  };
};
