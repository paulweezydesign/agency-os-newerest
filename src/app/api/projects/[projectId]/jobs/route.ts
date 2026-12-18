import { auth } from "@/auth";
import { toAuthSession } from "@/lib/auth/to-auth-session";
import { getKickoffService } from "@/lib/jobs/get-kickoff-service";
import { handleListJobs, handleStartJob, jobsAccessError } from "@/lib/jobs/jobs-api";

type RouteContext = {
  params: Promise<{ projectId: string }>;
};

export const GET = async (_request: Request, context: RouteContext) => {
  const { projectId } = await context.params;
  const session = toAuthSession(await auth());
  const denied = jobsAccessError(session);
  if (denied) return Response.json(denied.body, { status: denied.status });
  const service = await getKickoffService();
  const result = await handleListJobs({ session, service, projectId });
  return Response.json(result.body, { status: result.status });
};

export const POST = async (request: Request, context: RouteContext) => {
  const { projectId } = await context.params;
  const session = toAuthSession(await auth());
  const denied = jobsAccessError(session);
  if (denied) return Response.json(denied.body, { status: denied.status });
  const service = await getKickoffService();
  const body = await request.json().catch(() => ({}));
  const result = await handleStartJob({ session, service, projectId, body });
  return Response.json(result.body, { status: result.status });
};
