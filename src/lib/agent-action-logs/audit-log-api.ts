import { resolveOperatorApiAccess } from "@/lib/auth/operator-api-access";
import type { AuthSession } from "@/lib/auth/session-context";
import {
  InvalidAgentActionLogCursorError,
  type AgentActionLogCursor,
  type AgentActionLogRepository,
} from "./agent-action-log-repository";
import type { AgentActionLog } from "./schemas";

export const AUDIT_LOG_PAGE_SIZE = 50;

type SearchValue = string | string[] | undefined;

/** The page's query string, as Next.js hands it over. */
export type AuditLogQuery = { before?: SearchValue; correlationId?: SearchValue };

export type AuditLogView = {
  entries: AgentActionLog[];
  correlationId?: string;
  /** Whether this is the newest page: no cursor, or one that was refused. */
  newest: boolean;
  /** The `before` value of the next, older page, or null when there is none. */
  olderCursor: string | null;
};

export type AuditLogResult =
  | { status: 200; body: AuditLogView }
  | { status: 401 | 403; body: { error: string } };

const CURSOR = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z)_([A-Za-z0-9-]{1,64})$/;

export const formatAuditLogCursor = ({ timestamp, id }: AgentActionLogCursor): string =>
  `${timestamp}_${id}`;

/** A cursor this page wrote, or undefined for anything else. */
export const parseAuditLogCursor = (value: string | undefined): AgentActionLogCursor | undefined => {
  const match = value?.match(CURSOR);
  if (!match) return undefined;
  const [, timestamp, id] = match;
  const at = new Date(timestamp!);
  return !Number.isNaN(at.getTime()) && at.toISOString() === timestamp
    ? { timestamp: timestamp!, id: id! }
    : undefined;
};

// A repeated parameter is not one this page wrote.
const single = (value: SearchValue): string | undefined =>
  typeof value === "string" ? value : undefined;

/**
 * One page of the audit log of the session's tenant, newest first. Only an
 * admin or agent operator may read it. A cursor that is not valid shows the
 * newest page instead of an error.
 */
export const handleListAuditLog = async ({
  session,
  actionLogs,
  query,
}: {
  session: AuthSession;
  actionLogs: Pick<AgentActionLogRepository, "listPage">;
  query: AuditLogQuery;
}): Promise<AuditLogResult> => {
  const access = resolveOperatorApiAccess(session);
  if (access.status === "unauthenticated") {
    return { status: 401, body: { error: "Unauthorized" } };
  }
  if (access.status === "forbidden") {
    return { status: 403, body: { error: "Forbidden" } };
  }

  const correlationId = single(query.correlationId)?.trim() || undefined;
  const read = (before?: AgentActionLogCursor) =>
    actionLogs.listPage({
      tenantId: access.context.tenantId,
      limit: AUDIT_LOG_PAGE_SIZE,
      correlationId,
      before,
    });

  let before = parseAuditLogCursor(single(query.before));
  let page;
  try {
    page = await read(before);
  } catch (error) {
    if (!(error instanceof InvalidAgentActionLogCursorError)) throw error;
    before = undefined;
    page = await read();
  }

  return {
    status: 200,
    body: {
      entries: page.entries,
      correlationId,
      newest: before === undefined,
      olderCursor: page.older ? formatAuditLogCursor(page.older) : null,
    },
  };
};
