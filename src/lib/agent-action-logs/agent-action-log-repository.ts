import { randomUUID } from "node:crypto";
import type { AgentActionLog, AgentActionLogCreateInput } from "./schemas";

/** Where a page ends: the time and id of its oldest entry. */
export type AgentActionLogCursor = { timestamp: string; id: string };

export type AgentActionLogPageQuery = {
  tenantId: string;
  limit: number;
  correlationId?: string;
  /** Only entries older than this one, in the page's order. */
  before?: AgentActionLogCursor;
};

export type AgentActionLogPage = {
  /** Newest first, at most `limit`. */
  entries: AgentActionLog[];
  /** The cursor of the next, older page, or null when there is none. */
  older: AgentActionLogCursor | null;
};

/** The cursor cannot name an entry of this store, so no page starts there. */
export class InvalidAgentActionLogCursorError extends Error {
  constructor() {
    super("The audit log cursor is not valid");
    this.name = "InvalidAgentActionLogCursorError";
  }
}

export type AgentActionLogRepository = {
  append: (input: AgentActionLogCreateInput) => Promise<AgentActionLog>;
  listByCorrelationId: (
    tenantId: string,
    correlationId: string,
  ) => Promise<AgentActionLog[]>;
  listPage: (query: AgentActionLogPageQuery) => Promise<AgentActionLogPage>;
};

/** Splits one read of `limit + 1` entries into the page and the cursor after it. */
export const toAgentActionLogPage = (
  read: AgentActionLog[],
  limit: number,
): AgentActionLogPage => {
  const entries = read.slice(0, limit);
  const last = entries.at(-1);
  return {
    entries,
    older:
      read.length > limit && last
        ? { timestamp: last.timestamp, id: last.id }
        : null,
  };
};

export const createInMemoryAgentActionLogRepository =
  (): AgentActionLogRepository => {
    const logs: AgentActionLog[] = [];

    return {
      append: async (input) => {
        const entry: AgentActionLog = {
          id: randomUUID(),
          ...input,
          timestamp: new Date().toISOString(),
        };
        logs.push(entry);
        return entry;
      },
      listByCorrelationId: async (tenantId, correlationId) =>
        logs.filter(
          (log) =>
            log.tenantId === tenantId && log.correlationId === correlationId,
        ),
      listPage: async ({ tenantId, limit, correlationId, before }) => {
        // Entries of the same millisecond: the later append first, as ObjectIds order them in MongoDB.
        const ordered = logs
          .filter(
            (log) =>
              log.tenantId === tenantId &&
              (correlationId === undefined || log.correlationId === correlationId),
          )
          .reverse()
          .sort((a, b) => b.timestamp.localeCompare(a.timestamp));
        const at = before
          ? ordered.findIndex(
              (log) => log.id === before.id && log.timestamp === before.timestamp,
            )
          : -1;
        const older = !before
          ? ordered
          : at >= 0
            ? ordered.slice(at + 1)
            : ordered.filter((log) => log.timestamp < before.timestamp);
        return toAgentActionLogPage(older.slice(0, limit + 1), limit);
      },
    };
  };
