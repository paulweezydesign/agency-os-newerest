import { resolveOperatorApiAccess } from "@/lib/auth/operator-api-access";
import type { AuthSession } from "@/lib/auth/session-context";
import type { AgentActionLogRepository } from "./agent-action-log-repository";
import type { AgentActionLog } from "./schemas";

type ErrorBody = { error: string };

export type ApiResult<T> =
  | { status: 200; body: T }
  | { status: 401 | 403; body: ErrorBody };

/** How many entries the audit log shows when no correlation ID is asked for. */
export const AUDIT_LOG_PAGE_SIZE = 100;

/**
 * Lists the operator's tenant's audit entries, newest first: the latest
 * {@link AUDIT_LOG_PAGE_SIZE}, or every entry that shares one correlation ID.
 */
export const handleListAuditLog = async ({
  session,
  actionLogs,
  correlationId,
}: {
  session: AuthSession;
  actionLogs: Pick<AgentActionLogRepository, "listByTenant" | "listByCorrelationId">;
  correlationId?: string;
}): Promise<ApiResult<AgentActionLog[]>> => {
  const access = resolveOperatorApiAccess(session);

  switch (access.status) {
    case "unauthenticated":
      return { status: 401, body: { error: "Unauthorized" } };
    case "forbidden":
      return { status: 403, body: { error: "Forbidden" } };
    case "allow":
      break;
    default: {
      const _exhaustive: never = access;
      return _exhaustive;
    }
  }

  const { tenantId } = access.context;
  const wanted = correlationId?.trim();
  const entries = wanted
    ? await actionLogs.listByCorrelationId(tenantId, wanted)
    : await actionLogs.listByTenant(tenantId, AUDIT_LOG_PAGE_SIZE);

  // Newest first whichever list answered, so the page reads the same way.
  const newestFirst = [...entries].sort((a, b) =>
    b.timestamp.localeCompare(a.timestamp),
  );
  return { status: 200, body: newestFirst };
};
