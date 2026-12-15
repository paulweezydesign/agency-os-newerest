import { getApiSessionAccessError } from "@/lib/auth/api-session-access";
import { NextResponse } from "next/server";
import { auth } from "@/auth";
import { createMongooseAgentActionLogRepository } from "@/lib/agent-action-logs/mongoose-agent-action-log-repository";
import { handleRunClientPipeline } from "@/lib/client-pipeline/client-pipeline-api";
import { getClientPipelineService } from "@/lib/client-pipeline/get-client-pipeline-service";
import { toAuthSession } from "@/lib/auth/to-auth-session";

type RouteContext = {
  params: Promise<{ clientId: string }>;
};

export const POST = async (request: Request, context: RouteContext) => {
  const { clientId } = await context.params;
  const body = await request.json().catch(() => null);
  const session = toAuthSession(await auth());
  const accessError = getApiSessionAccessError(session);
  if (accessError) {
    return NextResponse.json(accessError.body, { status: accessError.status });
  }
  const service = await getClientPipelineService();
  const result = await handleRunClientPipeline({
    session,
    service,
    actionLogs: createMongooseAgentActionLogRepository(),
    clientId,
    body,
    headers: request.headers,
  });

  return NextResponse.json(result.body, { status: result.status });
};
