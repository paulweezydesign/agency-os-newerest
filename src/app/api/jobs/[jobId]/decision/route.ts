import { auth } from "@/auth";
import { toAuthSession } from "@/lib/auth/to-auth-session";
import { getKickoffService } from "@/lib/jobs/get-kickoff-service";
import { handleDecideJob, jobsAccessError } from "@/lib/jobs/jobs-api";

type RouteContext = {
  params: Promise<{ jobId: string }>;
};

export const POST = async (request: Request, context: RouteContext) => {
  const { jobId } = await context.params;
  const session = toAuthSession(await auth());
  const denied = jobsAccessError(session);
  if (denied) return Response.json(denied.body, { status: denied.status });
  const service = await getKickoffService();
  const body = await request.json().catch(() => ({}));
  const result = await handleDecideJob({ session, service, jobId, body });
  return Response.json(result.body, { status: result.status });
};
