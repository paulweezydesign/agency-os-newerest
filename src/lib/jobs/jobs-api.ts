import { ZodError } from "zod";
import { resolveOperatorApiAccess } from "@/lib/auth/operator-api-access";
import type { AuthSession } from "@/lib/auth/session-context";
import { invalidRequestBody, type FieldErrors } from "@/lib/forms/field-errors";
import type { EnvSource } from "@/lib/integrations/registry";
import { ProjectNotFoundError } from "@/lib/projects/project-service";
import { jobKickoffEnabled } from "./config";
import {
  JobApprovalUnavailableError,
  JobConflictError,
  JobNotFoundError,
  type KickoffService,
} from "./kickoff-service";
import { decideJobInputSchema, type Job } from "./schemas";

type ErrorBody = { error: string; fieldErrors?: FieldErrors };

export type JobsApiResult<T> =
  | { status: 200 | 201; body: T }
  | { status: 400 | 401 | 403 | 404 | 409 | 503; body: ErrorBody };

export const JOB_KICKOFF_OFF = "The one-step job kickoff is turned off.";

/** Checked before any storage is touched, so a signed-out caller learns nothing. */
export const jobsAccessError = (
  session: AuthSession,
  env: EnvSource = process.env,
): JobsApiResult<never> | null => {
  const access = resolveOperatorApiAccess(session);
  if (access.status === "unauthenticated") return { status: 401, body: { error: "Unauthorized" } };
  if (access.status === "forbidden") return { status: 403, body: { error: "Forbidden" } };
  if (!jobKickoffEnabled(env)) return { status: 404, body: { error: JOB_KICKOFF_OFF } };
  return null;
};

const operator = (session: AuthSession) => {
  const access = resolveOperatorApiAccess(session);
  return access.status === "allow" ? access.context : null;
};

const toError = (error: unknown): JobsApiResult<never> => {
  if (error instanceof ZodError) return { status: 400, body: invalidRequestBody(error) };
  if (error instanceof ProjectNotFoundError) return { status: 404, body: { error: "Project not found" } };
  if (error instanceof JobNotFoundError) return { status: 404, body: { error: "Job not found" } };
  if (error instanceof JobConflictError) return { status: 409, body: { error: error.message } };
  if (error instanceof JobApprovalUnavailableError) return { status: 409, body: { error: error.message } };
  throw error;
};

const withService = async <T>(
  session: AuthSession,
  work: (context: NonNullable<ReturnType<typeof operator>>) => Promise<JobsApiResult<T>>,
): Promise<JobsApiResult<T>> => {
  const denied = jobsAccessError(session);
  if (denied) return denied;
  try {
    return await work(operator(session)!);
  } catch (error) {
    return toError(error);
  }
};

export const handleStartJob = ({
  session,
  service,
  projectId,
  body,
}: {
  session: AuthSession;
  service: KickoffService;
  projectId: string;
  body: unknown;
}): Promise<JobsApiResult<Job>> =>
  withService(session, async (context) => {
    const { job, created } = await service.start({
      tenantId: context.tenantId,
      projectId,
      actorId: context.userId,
      input: body,
    });
    return { status: created ? 201 : 200, body: job };
  });

export const handleListJobs = ({
  session,
  service,
  projectId,
}: {
  session: AuthSession;
  service: KickoffService;
  projectId: string;
}): Promise<JobsApiResult<Job[]>> =>
  withService(session, async (context) => ({
    status: 200,
    body: await service.listByProject(context.tenantId, projectId),
  }));

export const handleGetJob = ({
  session,
  service,
  jobId,
}: {
  session: AuthSession;
  service: KickoffService;
  jobId: string;
}): Promise<JobsApiResult<Job>> =>
  withService(session, async (context) => {
    const job = await service.get(context.tenantId, jobId);
    return job ? { status: 200, body: job } : { status: 404, body: { error: "Job not found" } };
  });

export const handleDecideJob = ({
  session,
  service,
  jobId,
  body,
}: {
  session: AuthSession;
  service: KickoffService;
  jobId: string;
  body: unknown;
}): Promise<JobsApiResult<Job>> =>
  withService(session, async (context) => {
    const { decision } = decideJobInputSchema.parse(body);
    const job = await service.decide({
      tenantId: context.tenantId,
      jobId,
      decision,
      actorId: context.userId,
    });
    return { status: 200, body: job };
  });
