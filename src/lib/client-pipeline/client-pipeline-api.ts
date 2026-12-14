import { randomUUID } from "node:crypto";
import { ZodError } from "zod";
import type { AgentActionLogRepository } from "@/lib/agent-action-logs/agent-action-log-repository";
import {
  appendWriteEntry,
  AuditEntryNotWrittenError,
} from "@/lib/agent-action-logs/write-entry";
import { resolveOperatorApiAccess } from "@/lib/auth/operator-api-access";
import type { AuthSession } from "@/lib/auth/session-context";
import { ClientWorkflowReservedError } from "@/lib/clients/client-errors";
import type { ClientPipelineService } from "./client-pipeline-service";
import { runClientPipelineInputSchema } from "./schemas";

type ErrorBody = { error: string };

export type ApiResult<T> =
  | { status: 200; body: T }
  | { status: 400 | 401 | 403 | 404 | 409 | 503; body: ErrorBody };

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

const readCorrelationId = (headers?: Headers): string => {
  const fromHeader = headers?.get("x-correlation-id")?.trim();
  return fromHeader && fromHeader.length > 0 ? fromHeader : randomUUID();
};

/**
 * An operator's run leaves one clientPipeline.run entry. The pipeline service
 * writes none itself: the agent tool and the workflow log their own runs.
 */
export const handleRunClientPipeline = async (input: {
  session: AuthSession;
  service: ClientPipelineService;
  actionLogs: AgentActionLogRepository;
  clientId: string;
  body: unknown;
  headers?: Headers;
}): Promise<ApiResult<Awaited<ReturnType<ClientPipelineService["run"]>>>> => {
  const access = resolveOperatorApiAccess(input.session);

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
    const parsed = runClientPipelineInputSchema.parse(input.body);
    const correlationId = readCorrelationId(input.headers);
    const result = await input.service.run({
      tenantId: access.context.tenantId,
      clientId: input.clientId,
      leadScore: parsed.leadScore,
      contactEmail: parsed.contactEmail,
      requestedBy: access.context.userId,
      correlationId,
    });
    // Stage changes and queued gates cannot be taken back, so nothing is undone.
    await appendWriteEntry(
      input.actionLogs,
      { actorName: access.context.role, correlationId },
      {
        tenantId: access.context.tenantId,
        toolName: "clientPipeline.run",
        input: { clientId: input.clientId, ...parsed },
        output: {
          branch: result.branch,
          client: result.client,
          pendingEmailGateIds: result.pendingEmailGates.map((gate) => gate.id),
        },
        clientId: input.clientId,
      },
    );
    return { status: 200, body: result };
  } catch (error) {
    if (error instanceof ClientWorkflowReservedError) {
      return { status: 409, body: { error: "Client is reserved by a workflow; resume its existing run" } };
    }
    if (error instanceof ZodError) {
      return { status: 400, body: { error: "Invalid request" } };
    }
    if (error instanceof AuditEntryNotWrittenError) {
      return { status: 503, body: { error: error.message } };
    }
    if (error instanceof Error && error.message.includes("not found")) {
      return { status: 404, body: { error: "Client not found" } };
    }
    throw error;
  }
};
