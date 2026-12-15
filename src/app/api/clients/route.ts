import { getAgentActionLogRepository } from "@/lib/agent-action-logs/get-agent-action-log-repository";
import { getApiSessionAccessError } from "@/lib/auth/api-session-access";
import { NextResponse } from "next/server";
import { auth } from "@/auth";
import { toAuthSession } from "@/lib/auth/to-auth-session";
import {
  handleCreateClient,
  handleListClients,
} from "@/lib/clients/clients-api";
import { getClientService } from "@/lib/clients/get-client-service";

export const GET = async () => {
  const session = toAuthSession(await auth());
  const accessError = getApiSessionAccessError(session);
  if (accessError) {
    return NextResponse.json(accessError.body, { status: accessError.status });
  }
  const service = await getClientService();
  const result = await handleListClients({ session, service });
  return NextResponse.json(result.body, { status: result.status });
};

export const POST = async (request: Request) => {
  const session = toAuthSession(await auth());
  const accessError = getApiSessionAccessError(session);
  if (accessError) {
    return NextResponse.json(accessError.body, { status: accessError.status });
  }
  const service = await getClientService();
  const body: unknown = await request.json().catch(() => ({}));
  const result = await handleCreateClient({
    session,
    service,
    actionLogs: await getAgentActionLogRepository(),
    body,
    headers: request.headers,
  });
  return NextResponse.json(result.body, { status: result.status });
};
