import { getApiSessionAccessError } from "@/lib/auth/api-session-access";
import { NextResponse } from "next/server";
import { auth } from "@/auth";
import { toAuthSession } from "@/lib/auth/to-auth-session";
import { handleConnectionCheck } from "@/lib/integrations/connection-checks";

type RouteContext = {
  params: Promise<{ integrationId: string }>;
};

export const POST = async (_request: Request, context: RouteContext) => {
  const session = toAuthSession(await auth());
  const accessError = getApiSessionAccessError(session);
  if (accessError) {
    return NextResponse.json(accessError.body, { status: accessError.status });
  }
  const { integrationId } = await context.params;
  const result = await handleConnectionCheck({ session, integrationId });
  return NextResponse.json(result.body, { status: result.status });
};
