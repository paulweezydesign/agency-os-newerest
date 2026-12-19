import type { MastraMemory } from "@mastra/core/memory";
import { resolveOperatorApiAccess } from "@/lib/auth/operator-api-access";
import type { AuthSession } from "@/lib/auth/session-context";
import { PROJECT_MANAGER_ROLE, isSeedTeammateRole } from "./seed-roster";
import { agentChatMemory } from "./agent-memory";
import {
  readAgentMemoryView,
  readStoredChat,
  type AgentMemoryView,
  type StoredChatMessage,
} from "./agent-memory-view";

/**
 * GET /api/agents/[name]/history and GET /api/agents/[name]/memory. Both read
 * only the signed-in operator's own thread with that agent, named from the
 * session's tenant and user, never from the request. Nothing is written.
 */

type ErrorBody = { error: string };

export type AgentHistoryBody =
  | { enabled: false }
  | { enabled: true; messages: StoredChatMessage[] };

export type AgentMemoryBody = { enabled: false } | ({ enabled: true } & AgentMemoryView);

export type AgentMemoryApiResult<T> =
  | { status: 200; body: T }
  | { status: 401 | 403 | 404 | 503; body: ErrorBody };

export const AGENT_MEMORY_UNAVAILABLE = "Agent memory can't be read right now. Try again in a moment.";

/** A spawned teammate's id, as the spawned-agent repository makes them. */
const SPAWNED_AGENT = /^spawned:[A-Za-z0-9-]{1,64}$/;

/** The agent names a chat exists for; anything else is 404 before memory is touched. */
export const isMemoryAgentName = (name: string): boolean =>
  name === PROJECT_MANAGER_ROLE || isSeedTeammateRole(name) || SPAWNED_AGENT.test(name);

/** Checked before memory is loaded, so a signed-out caller learns nothing. */
export const agentMemoryAccessError = (
  session: AuthSession,
  agentName: string,
): AgentMemoryApiResult<never> | null => {
  const access = resolveOperatorApiAccess(session);
  if (access.status === "unauthenticated") return { status: 401, body: { error: "Unauthorized" } };
  if (access.status === "forbidden") return { status: 403, body: { error: "Forbidden" } };
  if (!isMemoryAgentName(agentName)) return { status: 404, body: { error: "Agent not found" } };
  return null;
};

/** Where the memory comes from: null when it is off or there is no database. */
export type LoadMemory = () => Promise<MastraMemory | null>;

// The class name only, as in chat: a driver's error message can carry a host.
const CLASS_NAME = /^[A-Za-z_$][A-Za-z0-9_$]{0,59}$/;
const reportReadFailure = (what: string, error: unknown): void => {
  const kind = error instanceof Error && CLASS_NAME.test(error.name) ? error.name : "unknown error";
  console.error(`[agents] reading agent ${what} failed: ${kind}`);
};

const withMemory = async <T>(
  {
    session,
    agentName,
    loadMemory,
    what,
  }: { session: AuthSession; agentName: string; loadMemory: LoadMemory; what: string },
  read: (memory: MastraMemory, scope: ReturnType<typeof agentChatMemory>) => Promise<T>,
): Promise<AgentMemoryApiResult<T | { enabled: false }>> => {
  const denied = agentMemoryAccessError(session, agentName);
  if (denied) return denied;
  const access = resolveOperatorApiAccess(session);
  if (access.status !== "allow") return { status: 403, body: { error: "Forbidden" } };
  const scope = agentChatMemory({
    tenantId: access.context.tenantId,
    userId: access.context.userId,
    agentName,
  });
  try {
    const memory = await loadMemory();
    if (!memory) return { status: 200, body: { enabled: false } };
    return { status: 200, body: await read(memory, scope) };
  } catch (error) {
    reportReadFailure(what, error);
    return { status: 503, body: { error: AGENT_MEMORY_UNAVAILABLE } };
  }
};

export const handleAgentHistory = (args: {
  session: AuthSession;
  agentName: string;
  loadMemory: LoadMemory;
}): Promise<AgentMemoryApiResult<AgentHistoryBody>> =>
  withMemory({ ...args, what: "history" }, async (memory, scope) => ({
    enabled: true as const,
    messages: await readStoredChat(memory, scope),
  }));

export const handleAgentMemoryView = (args: {
  session: AuthSession;
  agentName: string;
  loadMemory: LoadMemory;
}): Promise<AgentMemoryApiResult<AgentMemoryBody>> =>
  withMemory({ ...args, what: "memory" }, async (memory, scope) => ({
    enabled: true as const,
    ...(await readAgentMemoryView(memory, scope)),
  }));
