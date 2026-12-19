"use client";

import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
} from "react";
import { ArrowUp, Check, Copy, RotateCcw, SquarePen, Square } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  ChatMessageText,
  chatHistory,
  createId,
  sendChatTurn,
  type ChatMessage,
} from "./agent-chat";
import { MemoryDrawer } from "./memory-drawer";
import {
  loadClearedAt,
  mergeStoredHistory,
  parseStoredHistory,
  saveClearedAt,
} from "./stored-history";

/** The most messages kept in the browser for one agent's conversation. */
export const SAVED_MESSAGES = 100;

type ChatStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

const browserStorage = (): ChatStorage | null => {
  try {
    return typeof window !== "undefined" ? window.localStorage : null;
  } catch {
    // Storage can be blocked (private mode, a strict browser setting).
    return null;
  }
};

const isSavedMessage = (value: unknown): value is ChatMessage => {
  if (!value || typeof value !== "object") return false;
  const entry = value as Record<string, unknown>;
  return (
    typeof entry.id === "string" &&
    (entry.role === "user" || entry.role === "assistant") &&
    typeof entry.content === "string" &&
    ["streaming", "complete", "incomplete", "stopped"].includes(
      entry.state as string,
    )
  );
};

/** The conversation saved for `key`; a reply that was still streaming comes back incomplete. */
export const loadConversation = (
  storage: ChatStorage | null,
  key: string,
): ChatMessage[] => {
  try {
    const raw = storage?.getItem(key);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(isSavedMessage)
      .filter((entry) => !(entry.state === "streaming" && !entry.content))
      .map((entry) =>
        entry.state === "streaming" ? { ...entry, state: "incomplete" as const } : entry,
      )
      .slice(-SAVED_MESSAGES);
  } catch {
    return [];
  }
};

export const saveConversation = (
  storage: ChatStorage | null,
  key: string,
  messages: ChatMessage[],
) => {
  try {
    if (messages.length === 0) {
      storage?.removeItem(key);
    } else {
      storage?.setItem(key, JSON.stringify(messages.slice(-SAVED_MESSAGES)));
    }
  } catch {
    // A full or blocked storage only costs the saved copy, not the conversation on screen.
  }
};

/**
 * What a retry sends: the last message the operator wrote, the turns before it as
 * history, and the conversation trimmed back to that message.
 */
export const retryPlan = (messages: ChatMessage[]) => {
  const index = messages.findLastIndex((entry) => entry.role === "user");
  if (index === -1) return null;
  const kept = messages.slice(0, index + 1);
  return {
    message: messages[index].content,
    history: chatHistory(messages.slice(0, index)),
    kept,
  };
};

const formatTime = (createdAt?: number) =>
  createdAt
    ? new Date(createdAt).toLocaleTimeString([], {
        hour: "numeric",
        minute: "2-digit",
      })
    : null;

const CopyButton = ({ text }: { text: string }) => {
  const [copied, setCopied] = useState(false);
  return (
    <Button
      type="button"
      variant="ghost"
      size="icon-xs"
      aria-label={copied ? "Copied" : "Copy reply"}
      title={copied ? "Copied" : "Copy reply"}
      className="text-slate-500 hover:text-slate-900"
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(text);
          setCopied(true);
          window.setTimeout(() => setCopied(false), 1500);
        } catch {
          // Clipboard access can be refused; the text is still selectable.
        }
      }}
    >
      {copied ? <Check /> : <Copy />}
    </Button>
  );
};

export type ChatPanelProps = {
  /** The chat endpoint, e.g. /api/agents/project-manager/chat. */
  url: string;
  /** Where the conversation is kept in this browser between visits. */
  storageKey: string;
  /**
   * The agent's stored conversation (GET /api/agents/[name]/history). When it
   * answers, the panel shows it, so the chat is the same after a reload and on
   * any device; the browser's copy is then only a cache.
   */
  historyUrl?: string;
  /** What the agent remembers (GET /api/agents/[name]/memory), shown in "What I know". */
  memoryUrl?: string;
  /** How the agent is named on its replies and in the input. */
  agentLabel: string;
  /** What the empty conversation says. */
  emptyText: string;
  /** Starter prompts shown while the conversation is empty; a click puts one in the input to finish. */
  suggestions?: string[];
  className?: string;
};

export const ChatPanel = ({
  url,
  storageKey,
  historyUrl,
  memoryUrl,
  agentLabel,
  emptyText,
  suggestions = [],
  className = "",
}: ChatPanelProps) => {
  const inputId = useId();
  const [input, setInput] = useState("");
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [isSending, setIsSending] = useState(false);
  const abortRef = useRef<AbortController | null>(null);
  const logRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const stickToBottom = useRef(true);
  // Set once the operator sends, retries or clears, so a stored copy that
  // arrives later never replaces what they are doing.
  const touchedRef = useRef(false);
  /** True once the stored conversation loaded: the chat is then kept with the agent, not only here. */
  const [synced, setSynced] = useState(false);

  // Load after mount so the server render and the first client render match.
  useEffect(() => {
    const local = loadConversation(browserStorage(), storageKey);
    touchedRef.current = false;
    setSynced(false);
    setMessages(local);
    setLoaded(true);
    if (!historyUrl) return;

    const controller = new AbortController();
    void (async () => {
      try {
        const response = await fetch(historyUrl, {
          cache: "no-store",
          signal: controller.signal,
        });
        if (!response.ok) return;
        const stored = parseStoredHistory(await response.json());
        if (!stored || touchedRef.current) return;
        setMessages(
          mergeStoredHistory({
            stored,
            local,
            clearedAt: loadClearedAt(browserStorage(), storageKey),
          }),
        );
        setSynced(true);
      } catch {
        // Offline, signed out or memory down: the browser's copy stays on screen.
      }
    })();
    return () => controller.abort();
  }, [historyUrl, storageKey]);

  useEffect(() => {
    if (loaded) saveConversation(browserStorage(), storageKey, messages);
  }, [loaded, messages, storageKey]);

  // Follow a streaming reply, unless the operator scrolled up to read.
  useLayoutEffect(() => {
    const log = logRef.current;
    if (log && stickToBottom.current) {
      log.scrollTop = log.scrollHeight;
    }
  }, [messages]);

  // Grow the input with its text, up to about eight lines.
  useLayoutEffect(() => {
    const field = inputRef.current;
    if (!field) return;
    field.style.height = "auto";
    field.style.height = `${Math.min(field.scrollHeight, 200)}px`;
  }, [input]);

  useEffect(() => () => abortRef.current?.abort(), []);

  const runTurn = useCallback(
    async (
      message: string,
      history: ReturnType<typeof chatHistory>,
      base: ChatMessage[],
      appendUser: boolean,
    ) => {
      const assistantId = createId();
      touchedRef.current = true;
      const controller = new AbortController();
      abortRef.current = controller;
      stickToBottom.current = true;
      setError(null);
      setIsSending(true);
      setMessages([
        ...base,
        ...(appendUser
          ? [
              {
                id: createId(),
                role: "user" as const,
                content: message,
                state: "complete" as const,
                createdAt: Date.now(),
              },
            ]
          : []),
        {
          id: assistantId,
          role: "assistant",
          content: "",
          state: "streaming",
          createdAt: Date.now(),
        },
      ]);

      const failure = await sendChatTurn({
        url,
        message,
        history,
        assistantId,
        setMessages,
        signal: controller.signal,
      });
      if (abortRef.current === controller) abortRef.current = null;
      setError(failure);
      setIsSending(false);
      inputRef.current?.focus();
    },
    [url],
  );

  const send = (text: string) => {
    const message = text.trim();
    if (!message || isSending) return;
    setInput("");
    void runTurn(message, chatHistory(messages), messages, true);
  };

  const retry = () => {
    if (isSending) return;
    const plan = retryPlan(messages);
    if (!plan) return;
    void runTurn(plan.message, plan.history, plan.kept, false);
  };

  const stop = () => abortRef.current?.abort();

  const newChat = () => {
    if (isSending) return;
    touchedRef.current = true;
    if (historyUrl) saveClearedAt(browserStorage(), storageKey, Date.now());
    setMessages([]);
    setError(null);
    inputRef.current?.focus();
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      send(input);
    } else if (event.key === "Escape" && isSending) {
      event.preventDefault();
      stop();
    }
  };

  const last = messages.at(-1);
  const canRetry =
    !isSending &&
    (Boolean(error) ||
      // A reply stopped before any text leaves the operator's message last.
      last?.role === "user" ||
      (last?.role === "assistant" &&
        (last.state === "incomplete" || last.state === "stopped")));

  return (
    <section
      className={`flex min-h-[28rem] flex-col rounded-xl border border-slate-200 bg-white shadow-sm ${className}`}
    >
      {/* On a narrow screen the buttons wrap under the name, rather than push the page sideways. */}
      <header className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1 border-b border-slate-200 px-4 py-2">
        <p className="flex min-w-0 items-center gap-2 text-sm font-medium text-slate-700">
          <span
            aria-hidden="true"
            className={`size-2 shrink-0 rounded-full ${isSending ? "animate-pulse bg-amber-500" : "bg-teal-600"}`}
          />
          {isSending ? `${agentLabel} is replying…` : agentLabel}
        </p>
        <div className="ml-auto flex flex-wrap items-center justify-end gap-1">
          {memoryUrl ? <MemoryDrawer url={memoryUrl} agentLabel={agentLabel} /> : null}
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={newChat}
            title={
              synced
                ? `Clears this screen. ${agentLabel} still remembers the conversation.`
                : undefined
            }
            disabled={isSending || messages.length === 0}
            focusableWhenDisabled
            className="text-slate-600 aria-disabled:opacity-50"
          >
            <SquarePen />
            New chat
          </Button>
        </div>
      </header>

      <div
        ref={logRef}
        role="log"
        aria-label={`Conversation with ${agentLabel}`}
        // The reply streams in piece by piece: hold announcements until it is complete.
        aria-busy={isSending}
        tabIndex={0}
        onScroll={(event) => {
          const log = event.currentTarget;
          stickToBottom.current =
            log.scrollHeight - log.scrollTop - log.clientHeight < 48;
        }}
        className="flex max-h-[32rem] min-h-[16rem] flex-1 flex-col gap-3 overflow-y-auto px-4 py-4 outline-none"
      >
        {messages.length === 0 ? (
          <div className="m-auto flex max-w-md flex-col items-center gap-4 text-center">
            <p className="text-sm text-slate-500">{emptyText}</p>
            {suggestions.length > 0 ? (
              <ul className="flex flex-wrap justify-center gap-2" aria-label="Suggested messages">
                {suggestions.map((suggestion) => (
                  <li key={suggestion}>
                    <button
                      type="button"
                      onClick={() => {
                        setInput(suggestion);
                        inputRef.current?.focus();
                      }}
                      className="rounded-full border border-slate-300 bg-white px-3 py-1.5 text-left text-sm text-slate-700 transition hover:border-teal-700 hover:bg-teal-50 hover:text-teal-900"
                    >
                      {suggestion.trim()}…
                    </button>
                  </li>
                ))}
              </ul>
            ) : null}
          </div>
        ) : (
          messages.map((entry) => {
            const time = formatTime(entry.createdAt);
            const isUser = entry.role === "user";
            return (
              <div
                key={entry.id}
                className={`group flex flex-col ${isUser ? "items-end" : "items-start"}`}
              >
                <div
                  className={
                    isUser
                      ? "ml-10 max-w-[85%] rounded-2xl rounded-br-sm bg-teal-700 px-3.5 py-2 text-sm text-white"
                      : "mr-10 max-w-[85%] rounded-2xl rounded-bl-sm bg-slate-100 px-3.5 py-2 text-sm leading-relaxed text-slate-800"
                  }
                >
                  <p className="sr-only">{isUser ? "You" : agentLabel}</p>
                  <ChatMessageText message={entry} />
                </div>
                <div className="mt-0.5 flex h-6 items-center gap-1 px-1 text-xs text-slate-400">
                  {time ? <span>{time}</span> : null}
                  {!isUser && entry.content && entry.state !== "streaming" ? (
                    <span className="opacity-100 transition sm:opacity-0 sm:group-focus-within:opacity-100 sm:group-hover:opacity-100">
                      <CopyButton text={entry.content} />
                    </span>
                  ) : null}
                </div>
              </div>
            );
          })
        )}
      </div>

      <div className="border-t border-slate-200 px-4 py-3">
        {error || canRetry ? (
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
            {error ? (
              <p role="alert" className="text-sm text-red-700">
                {error}
              </p>
            ) : (
              <span />
            )}
            {canRetry ? (
              <Button type="button" variant="outline" size="sm" onClick={retry}>
                <RotateCcw />
                Try again
              </Button>
            ) : null}
          </div>
        ) : null}
        <form
          className="flex flex-col gap-1"
          onSubmit={(event) => {
            event.preventDefault();
            send(input);
          }}
        >
          <label htmlFor={inputId} className="sr-only">
            Message {agentLabel}
          </label>
          <div className="flex items-end gap-2 rounded-xl border border-slate-300 bg-white px-3 py-2 focus-within:border-teal-700">
            <textarea
              ref={inputRef}
              id={inputId}
              rows={1}
              value={input}
              onChange={(event) => setInput(event.target.value)}
              onKeyDown={onKeyDown}
              placeholder={`Message ${agentLabel}…`}
              className="max-h-[200px] min-w-0 flex-1 resize-none bg-transparent py-1 text-sm outline-none placeholder:text-slate-400"
            />
            {isSending ? (
              <Button
                type="button"
                size="icon-sm"
                variant="secondary"
                onClick={stop}
                aria-label="Stop reply"
                title="Stop (Esc)"
              >
                <Square className="fill-current" />
              </Button>
            ) : (
              <Button
                type="submit"
                size="icon-sm"
                disabled={input.trim().length === 0}
                focusableWhenDisabled
                aria-label="Send"
                title="Send (Enter)"
                className="aria-disabled:opacity-40"
              >
                <ArrowUp />
              </Button>
            )}
          </div>
          <p className="px-1 text-xs text-slate-400">
            Enter to send, Shift+Enter for a new line.{" "}
            {synced
              ? `Your conversation is saved with ${agentLabel}, so it's here on any device.`
              : "Your conversation is kept in this browser."}
          </p>
        </form>
      </div>
    </section>
  );
};

/**
 * Where one signed-in user's conversation with one agent is kept, so another
 * account signed in on the same browser never sees or sends it.
 */
export const chatStorageKey = (userId: string, agentName: string) =>
  `agencyos:chat:${userId}:${agentName}`;

/** Starter questions for any teammate, so every agent chat opens the same way. */
export const TEAMMATE_SUGGESTIONS = [
  "What's assigned to you right now?",
  "Give me a status update on your Tasks.",
  "How will you approach your next Task?",
  "Is anything blocking you?",
];

type AgentChatProps = {
  agentName: string;
  /** How the agent is named to people, e.g. "Tech Lead". */
  agentLabel?: string;
  userId: string;
};

/** The three endpoints of one agent's chat. A spawned specialist's name ("spawned:…") is percent-encoded. */
export const agentChatUrls = (agentName: string) => {
  const base = `/api/agents/${encodeURIComponent(agentName)}`;
  return {
    url: `${base}/chat`,
    historyUrl: `${base}/history`,
    memoryUrl: `${base}/memory`,
  };
};

export const AgentChat = ({ agentName, agentLabel = agentName, userId }: AgentChatProps) => (
  <ChatPanel
    {...agentChatUrls(agentName)}
    storageKey={chatStorageKey(userId, agentName)}
    agentLabel={agentLabel}
    emptyText={`${agentLabel} is on your team. Ask what's assigned to them, where it stands, or how they'll approach it.`}
    suggestions={TEAMMATE_SUGGESTIONS}
  />
);
