import type { MastraDBMessage, MastraMemory } from "@mastra/core/memory";
import type { ObservationalMemoryRecord } from "@mastra/core/storage";
import type { ChatMemoryScope } from "./project-manager-chat-api";

/**
 * Read-only views of what an agent has stored for one operator: the chat
 * thread itself, so the panel can show the real conversation on any device,
 * and the observational memory the agent answers with ("What I know").
 * Nothing here writes to memory.
 */

/** The most stored messages the panel loads; the same as the browser keeps. */
export const STORED_HISTORY_MESSAGES = 100;

/** One message as the chat panel shows it. */
export type StoredChatMessage = {
  id: string;
  role: "user" | "assistant";
  content: string;
  /** ms since the epoch */
  createdAt: number;
};

const textOf = (message: MastraDBMessage): string => {
  const parts = Array.isArray(message.content?.parts) ? message.content.parts : [];
  const text = parts
    .flatMap((part) =>
      part && part.type === "text" && typeof (part as { text?: unknown }).text === "string"
        ? [(part as { text: string }).text]
        : [],
    )
    .join("");
  if (text.trim()) return text;
  // Older Mastra messages keep plain text in `content.content`.
  const legacy = (message.content as { content?: unknown } | undefined)?.content;
  return typeof legacy === "string" ? legacy : "";
};

const timeOf = (value: unknown): number => {
  const time = value instanceof Date ? value.getTime() : new Date(value as string).getTime();
  return Number.isFinite(time) ? time : 0;
};

/**
 * What the panel shows from the stored thread, oldest first: the operator's
 * messages and the agent's replies, as text. Tool calls, memory markers and
 * signals are left out. One reply can be stored as several assistant messages
 * (one per model step); they are joined, as the stream joined them on screen.
 */
export const toStoredChatMessages = (messages: MastraDBMessage[]): StoredChatMessage[] => {
  const ordered = [...messages].sort((a, b) => timeOf(a.createdAt) - timeOf(b.createdAt));
  const out: StoredChatMessage[] = [];
  for (const message of ordered) {
    if (message.role !== "user" && message.role !== "assistant") continue;
    const content = textOf(message);
    if (!content.trim()) continue;
    const previous = out.at(-1);
    if (message.role === "assistant" && previous?.role === "assistant") {
      previous.content = `${previous.content}\n\n${content}`;
      continue;
    }
    out.push({
      id: message.id,
      role: message.role,
      content,
      createdAt: timeOf(message.createdAt),
    });
  }
  return out;
};

const memoryStoreOf = async (memory: MastraMemory) => {
  const store = await memory.storage.getStore("memory");
  if (!store) throw new Error("Agent memory has no message store");
  return store;
};

/** The last STORED_HISTORY_MESSAGES messages of one operator's thread with one agent. */
export const readStoredChat = async (
  memory: MastraMemory,
  scope: ChatMemoryScope,
): Promise<StoredChatMessage[]> => {
  const store = await memoryStoreOf(memory);
  const { messages } = await store.listMessages({
    threadId: scope.thread,
    resourceId: scope.resource,
    perPage: STORED_HISTORY_MESSAGES,
    page: 0,
    orderBy: { field: "createdAt", direction: "DESC" },
    includeTotal: false,
  });
  return toStoredChatMessages(messages).slice(-STORED_HISTORY_MESSAGES);
};

/** What the "What I know" drawer shows. */
export type AgentMemoryView = {
  /** The agent's condensed notes, as Mastra keeps them; null before the first observation. */
  observations: string | null;
  /** When the notes last changed, ms since the epoch. */
  updatedAt: number | null;
  /** How many times the notes were condensed again by the Reflector. */
  reflections: number;
  /** Tokens of chat the notes were made from, all told. */
  tokensObserved: number;
  /** Structured working memory; null until it is set up for these agents. */
  workingMemory: string | null;
};

export const toAgentMemoryView = (
  record: ObservationalMemoryRecord | null,
  workingMemory: string | null,
): AgentMemoryView => {
  const observations = record?.activeObservations?.trim() ? record.activeObservations.trim() : null;
  return {
    observations,
    updatedAt: record ? timeOf(record.updatedAt) || null : null,
    reflections: record?.generationCount ?? 0,
    tokensObserved: record?.totalTokensObserved ?? 0,
    workingMemory: workingMemory?.trim() ? workingMemory.trim() : null,
  };
};

/** The observation log and working memory for one operator's thread with one agent. */
export const readAgentMemoryView = async (
  memory: MastraMemory,
  scope: ChatMemoryScope,
): Promise<AgentMemoryView> => {
  const store = await memoryStoreOf(memory);
  const [record, workingMemory] = await Promise.all([
    store.getObservationalMemory(scope.thread, scope.resource),
    memory.getWorkingMemory({ threadId: scope.thread, resourceId: scope.resource }),
  ]);
  return toAgentMemoryView(record, workingMemory);
};
