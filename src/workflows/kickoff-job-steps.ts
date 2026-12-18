import { FatalError } from "workflow";

// Each step loads the kickoff service inside its body. Step code runs with
// full Node access; the workflow bundle never sees these imports.
const service = async () => (await import("@/lib/jobs/get-kickoff-service")).getKickoffService();

/** Errors a retry can't fix: a missing Job or Project, or a Job in the wrong state. */
const FATAL_ERRORS = new Set(["JobNotFoundError", "JobConflictError", "ProjectNotFoundError", "ZodError"]);

const run = async <T>(work: () => Promise<T>): Promise<T> => {
  try {
    return await work();
  } catch (error) {
    if (error instanceof Error && FATAL_ERRORS.has(error.name)) {
      throw new FatalError(error.message);
    }
    throw error;
  }
};

// Steps return nothing the workflow needs: the Job record in MongoDB is the
// source of truth, which keeps the workflow's event log small.

export async function draftBriefStep(tenantId: string, jobId: string): Promise<void> {
  "use step";
  await run(async () => (await service()).draftBrief(tenantId, jobId));
}

export async function draftSowStep(tenantId: string, jobId: string): Promise<void> {
  "use step";
  await run(async () => (await service()).draftSow(tenantId, jobId));
}

export async function markAwaitingApprovalStep(tenantId: string, jobId: string): Promise<void> {
  "use step";
  await run(async () => (await service()).markAwaitingApproval(tenantId, jobId));
}

export async function createTasksStep(tenantId: string, jobId: string): Promise<void> {
  "use step";
  await run(async () => (await service()).createTasks(tenantId, jobId));
}

export async function completeStep(tenantId: string, jobId: string): Promise<void> {
  "use step";
  await run(async () => (await service()).complete(tenantId, jobId));
}

export async function markDeniedStep(tenantId: string, jobId: string): Promise<void> {
  "use step";
  await run(async () => (await service()).markDenied(tenantId, jobId));
}

export async function markFailedStep(tenantId: string, jobId: string, message: string): Promise<void> {
  "use step";
  await run(async () => (await service()).markFailed(tenantId, jobId, message));
}
