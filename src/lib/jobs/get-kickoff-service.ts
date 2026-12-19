import { createMongooseAgentActionLogRepository } from "@/lib/agent-action-logs/mongoose-agent-action-log-repository";
import { getAgentMemory } from "@/lib/agents/agent-memory";
import { getClientService } from "@/lib/clients/get-client-service";
import { connectMongo } from "@/lib/db/mongodb";
import { getArtifactService } from "@/lib/project-artifacts/get-artifact-service";
import { getProjectService } from "@/lib/projects/get-project-service";
import { getTaskService } from "@/lib/tasks/get-task-service";
import { jobApprovalToken } from "./approval";
import {
  createKickoffService,
  JobApprovalNotDeliveredError,
  type KickoffRuns,
  type KickoffService,
} from "./kickoff-service";
import { createMemoryClientNotesReader } from "./client-notes-for-job";
import { createMastraKickoffWriter } from "./mastra-kickoff-writer";
import { createMongooseJobRepository } from "./mongoose-job-repository";

/** Starts and resumes the kickoff on Vercel Workflow. */
export const workflowKickoffRuns: KickoffRuns = {
  start: async (input) => {
    const [{ start }, { kickoffJob }] = await Promise.all([
      import("workflow/api"),
      import("@/workflows/kickoff-job"),
    ]);
    const run = await start(kickoffJob, [input]);
    return run.runId;
  },
  resumeApproval: async (jobId, payload) => {
    const [{ resumeHook }, { HookNotFoundError }] = await Promise.all([
      import("workflow/api"),
      import("workflow/errors"),
    ]);
    try {
      await resumeHook(jobApprovalToken(jobId), payload);
    } catch (error) {
      // Only HookNotFoundError means nothing was recorded. Any other error may
      // have committed, so it must not be retried as a new delivery.
      if (HookNotFoundError.is(error)) throw new JobApprovalNotDeliveredError(error.message);
      throw error;
    }
  },
};

let cached: KickoffService | null = null;

export const getKickoffService = async (): Promise<KickoffService> => {
  if (cached) return cached;
  await connectMongo();
  const [projects, artifacts, tasks, clients] = await Promise.all([
    getProjectService(),
    getArtifactService(),
    getTaskService(),
    getClientService(),
  ]);
  cached = createKickoffService({
    jobs: createMongooseJobRepository(),
    projects,
    artifacts,
    tasks,
    actionLogs: createMongooseAgentActionLogRepository(),
    writer: createMastraKickoffWriter(),
    runs: workflowKickoffRuns,
    clients,
    clientNotes: createMemoryClientNotesReader(async () => (await getAgentMemory())?.observational ?? null),
  });
  return cached;
};
