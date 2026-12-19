import type { ChatMessage } from "./agent-chat";

/**
 * The chat panel shows the conversation stored with the agent (Mastra's
 * thread in MongoDB), so it is the same after a reload and on another device.
 * The browser's copy is only a cache: it shows at once while the stored one
 * loads, and stands in when memory is off or can't be read.
 */

type ChatStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

const isStoredMessage = (value: unknown): value is {
  id: string;
  role: "user" | "assistant";
  content: string;
  createdAt: number;
} => {
  if (!value || typeof value !== "object") return false;
  const entry = value as Record<string, unknown>;
  return (
    typeof entry.id === "string" &&
    (entry.role === "user" || entry.role === "assistant") &&
    typeof entry.content === "string" &&
    typeof entry.createdAt === "number" &&
    Number.isFinite(entry.createdAt)
  );
};

/**
 * The messages in a GET /api/agents/[name]/history answer, or null when the
 * agent keeps no stored conversation (memory off) or the answer is not one.
 */
export const parseStoredHistory = (body: unknown): ChatMessage[] | null => {
  if (!body || typeof body !== "object") return null;
  const { enabled, messages } = body as { enabled?: unknown; messages?: unknown };
  if (enabled !== true || !Array.isArray(messages)) return null;
  return messages.filter(isStoredMessage).map(({ id, role, content, createdAt }) => ({
    id,
    role,
    content,
    createdAt,
    state: "complete" as const,
  }));
};

/** Where "New chat" records, in this browser, the moment the screen was cleared. */
export const clearedAtKey = (storageKey: string) => `${storageKey}:cleared-at`;

export const loadClearedAt = (storage: ChatStorage | null, storageKey: string): number => {
  try {
    const value = Number(storage?.getItem(clearedAtKey(storageKey)));
    return Number.isFinite(value) && value > 0 ? value : 0;
  } catch {
    return 0;
  }
};

export const saveClearedAt = (storage: ChatStorage | null, storageKey: string, at: number) => {
  try {
    storage?.setItem(clearedAtKey(storageKey), String(at));
  } catch {
    // Blocked storage only means stored messages come back after a reload.
  }
};

/**
 * The browser's unfinished last turn: everything after its last complete
 * reply. A turn whose reply failed or was stopped may not be stored with the
 * agent, and keeping it on screen lets the operator try it again.
 */
const unfinishedTail = (local: ChatMessage[]): ChatMessage[] => {
  const lastReply = local.findLastIndex(
    (entry) => entry.role === "assistant" && entry.state === "complete",
  );
  return local.slice(lastReply + 1);
};

/**
 * What the panel shows once the stored conversation has loaded.
 *
 * - Stored messages from before the last "New chat" in this browser stay hidden.
 * - With nothing stored to show (memory just turned on, or everything
 *   hidden), the browser's copy stays.
 * - Otherwise the stored conversation is shown, followed by the browser's
 *   unfinished last turn when the stored one doesn't already hold it as its
 *   latest question.
 */
export const mergeStoredHistory = ({
  stored,
  local,
  clearedAt,
}: {
  stored: ChatMessage[];
  local: ChatMessage[];
  clearedAt: number;
}): ChatMessage[] => {
  const visible = stored.filter((entry) => (entry.createdAt ?? 0) > clearedAt);
  if (visible.length === 0) return local;
  const tail = unfinishedTail(local);
  // Only a turn that starts with the operator's message can be tried again.
  if (tail.length === 0 || tail[0].role !== "user") return visible;
  // The server may have stored that turn, with or without its reply, even
  // though this browser's stream was cut off: then the stored copy stands.
  const lastStoredQuestion = visible.findLast((entry) => entry.role === "user");
  const alreadyStored = lastStoredQuestion?.content.trim() === tail[0].content.trim();
  return alreadyStored ? visible : [...visible, ...tail];
};
