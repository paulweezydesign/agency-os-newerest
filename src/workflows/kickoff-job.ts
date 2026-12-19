import { createHook } from "workflow";
import { jobApprovalToken, type JobApprovalPayload } from "@/lib/jobs/approval";
import {
  completeStep,
  createTasksStep,
  draftBriefStep,
  draftSowStep,
  markAwaitingApprovalStep,
  markDeniedStep,
  markFailedStep,
} from "./kickoff-job-steps";

export type KickoffJobInput = { tenantId: string; jobId: string };

/** What the operator reads on the Job when a phase fails; the cause stays in the run's log. */
const FAILURE_MESSAGES = {
  brief: "The Tech Lead couldn't draft the brief.",
  sow: "The Project Manager couldn't draft the SOW.",
  approval: "The kickoff stopped while waiting for the SOW decision.",
  tasks: "The Project Manager couldn't create the Tasks.",
} as const;

/**
 * One-step job kickoff: brief, draft SOW, wait for an operator to approve the
 * SOW, then Tasks. Durable: each step's result is saved, so a redeploy or a
 * crash resumes where the run stopped, and the wait for approval costs
 * nothing while it lasts. All I/O happens in steps; this function only
 * decides the order.
 */
export async function kickoffJob({ tenantId, jobId }: KickoffJobInput) {
  "use workflow";

  let phase: keyof typeof FAILURE_MESSAGES = "brief";
  try {
    await draftBriefStep(tenantId, jobId);

    phase = "sow";
    await draftSowStep(tenantId, jobId);

    phase = "approval";
    // Made before the Job shows as waiting, so a decision can always find it.
    const approval = createHook<JobApprovalPayload>({ token: jobApprovalToken(jobId) });
    await markAwaitingApprovalStep(tenantId, jobId);
    const { decision } = await approval;

    if (decision !== "approve") {
      await markDeniedStep(tenantId, jobId);
      return { jobId, state: "denied" as const };
    }

    phase = "tasks";
    await createTasksStep(tenantId, jobId);
    await completeStep(tenantId, jobId);
    return { jobId, state: "completed" as const };
  } catch (error) {
    await markFailedStep(tenantId, jobId, FAILURE_MESSAGES[phase]);
    throw error;
  }
}
