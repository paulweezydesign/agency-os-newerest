import { ZodError } from "zod";
import type { AgentActionLogRepository } from "@/lib/agent-action-logs/agent-action-log-repository";
import { readCorrelationId } from "@/lib/agent-action-logs/correlation-id";
import { resolveOperatorApiAccess } from "@/lib/auth/operator-api-access";
import type { AuthSession } from "@/lib/auth/session-context";
import type { ClientService } from "./client-service";
import { createClientInputSchema, type Client } from "./schemas";

type ErrorBody = { error: string };

export type ApiResult<T> =
  | { status: 200 | 201; body: T }
  | { status: 400 | 401 | 403 | 404; body: ErrorBody };

type HandlerDeps = {
  session: AuthSession;
  service: ClientService;
};

const toAuthError = (
  status: "unauthenticated" | "forbidden",
): ApiResult<never> => {
  switch (status) {
    case "unauthenticated":
      return { status: 401, body: { error: "Unauthorized" } };
    case "forbidden":
      return { status: 403, body: { error: "Forbidden" } };
    default: {
      const _exhaustive: never = status;
      return _exhaustive;
    }
  }
};

/**
 * Creates a Client and writes a `clients.create` audit entry for it. The entry
 * is written after the save, as Task audits are, so a failed save leaves none.
 */
export const handleCreateClient = async ({
  session,
  service,
  actionLogs,
  body,
  headers,
}: HandlerDeps & {
  actionLogs: Pick<AgentActionLogRepository, "append">;
  body: unknown;
  headers?: Headers;
}): Promise<ApiResult<Client>> => {
  const access = resolveOperatorApiAccess(session);

  switch (access.status) {
    case "unauthenticated":
    case "forbidden":
      return toAuthError(access.status);
    case "allow":
      break;
    default: {
      const _exhaustive: never = access;
      return _exhaustive;
    }
  }

  try {
    const parsed = createClientInputSchema.parse(body);
    const created = await service.create({
      tenantId: access.context.tenantId,
      name: parsed.name,
      contactEmail: parsed.contactEmail,
    });

    await actionLogs.append({
      tenantId: access.context.tenantId,
      agentName: access.context.role,
      toolName: "clients.create",
      input: parsed,
      output: created,
      status: "success",
      correlationId: readCorrelationId(headers),
    });

    return { status: 201, body: created };
  } catch (error) {
    if (error instanceof ZodError) {
      return { status: 400, body: { error: "Invalid request" } };
    }

    throw error;
  }
};

export const handleListClients = async ({
  session,
  service,
}: HandlerDeps): Promise<ApiResult<Client[]>> => {
  const access = resolveOperatorApiAccess(session);

  switch (access.status) {
    case "unauthenticated":
    case "forbidden":
      return toAuthError(access.status);
    case "allow":
      break;
    default: {
      const _exhaustive: never = access;
      return _exhaustive;
    }
  }

  const clients = await service.list(access.context.tenantId);
  return { status: 200, body: clients };
};

export const handleGetClient = async ({
  session,
  service,
  clientId,
}: HandlerDeps & { clientId: string }): Promise<ApiResult<Client>> => {
  const access = resolveOperatorApiAccess(session);

  switch (access.status) {
    case "unauthenticated":
    case "forbidden":
      return toAuthError(access.status);
    case "allow":
      break;
    default: {
      const _exhaustive: never = access;
      return _exhaustive;
    }
  }

  const client = await service.get(access.context.tenantId, clientId);

  if (!client) {
    return { status: 404, body: { error: "Not found" } };
  }

  return { status: 200, body: client };
};
