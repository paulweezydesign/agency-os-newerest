import type { AgentActionLogRepository } from "@/lib/agent-action-logs/agent-action-log-repository";
import { isSeedTeammateRole } from "@/lib/agents/seed-roster";
import type { ClientService } from "@/lib/clients/client-service";
import type { ArtifactService } from "@/lib/project-artifacts/artifact-service";
import type { ProjectArtifact } from "@/lib/project-artifacts/schemas";
import { ProjectNotFoundError, type ProjectService } from "@/lib/projects/project-service";
import type { TaskService } from "@/lib/tasks/task-service";
import type { JobApprovalPayload } from "./approval";
import type { ClientNotesReader } from "./client-notes-for-job";
import type { JobRepository } from "./job-repository";
import type { KickoffWriter } from "./kickoff-writer";
import {
  MAX_PLANNED_TASKS,
  isFinishedJobState,
  plannedTaskSchema,
  startJobInputSchema,
  type Job,
  type JobDecision,
  type PlannedTask,
} from "./schemas";

export class JobNotFoundError extends Error {
  constructor(message = "Job not found for tenant") {
    super(message);
    this.name = "JobNotFoundError";
  }
}

/** The Job is not in a state where this can happen, such as a second decision. */
export class JobConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "JobConflictError";
  }
}

/** The workflow could not take the decision yet; the Job is left waiting. */
export class JobApprovalUnavailableError extends Error {
  constructor(message = "The kickoff isn't ready for a decision yet. Try again in a moment.") {
    super(message);
    this.name = "JobApprovalUnavailableError";
  }
}

/**
 * The workflow refused the decision, so nothing was delivered. resumeApproval
 * throws this only when that is certain; any other error may mean the
 * decision did land.
 */
export class JobApprovalNotDeliveredError extends Error {
  constructor(message = "The kickoff wasn't waiting for this decision.") {
    super(message);
    this.name = "JobApprovalNotDeliveredError";
  }
}

export type KickoffRuns = {
  /** Starts the durable kickoff workflow and returns its run id. */
  start: (input: { tenantId: string; jobId: string }) => Promise<string>;
  /**
   * Hands the operator's decision to the workflow waiting on it. Throws
   * JobApprovalNotDeliveredError when the workflow certainly didn't take it.
   */
  resumeApproval: (jobId: string, payload: JobApprovalPayload) => Promise<void>;
};

export type KickoffServiceDeps = {
  jobs: JobRepository;
  projects: Pick<ProjectService, "get">;
  artifacts: Pick<ArtifactService, "createProjectBrief" | "generateSOW" | "listByProject">;
  tasks: Pick<TaskService, "create" | "listByProject">;
  actionLogs: AgentActionLogRepository;
  writer: KickoffWriter;
  runs: KickoffRuns;
  /**
   * The starting operator's notes about the Project's Client, so the brief and
   * SOW start informed. Leave both out to draft from the job description alone.
   */
  clients?: Pick<ClientService, "get">;
  clientNotes?: ClientNotesReader;
  now?: () => Date;
};

export type KickoffService = ReturnType<typeof createKickoffService>;

/** Every action log line of one Job shares this, so the audit log shows the Job as one story. */
export const jobCorrelationId = (jobId: string) => `job:${jobId}`;

const KICKOFF_AGENT = "kickoff";
const JOB_LIST_LIMIT = 20;

const sameTitle = (a: string, b: string) =>
  a.trim().toLowerCase().replace(/\s+/g, " ") === b.trim().toLowerCase().replace(/\s+/g, " ");

const errorMessage = (error: unknown) =>
  error instanceof Error ? error.message : "Unknown error";

/**
 * Keeps a bounded plan with unique ids/titles and known acyclic dependencies.
 * Unknown owners become unassigned; dependencies on a discarded Task disappear.
 */
export const normalizePlannedTasks = (tasks: readonly unknown[]): PlannedTask[] => {
  const kept: PlannedTask[] = [];
  for (const candidate of tasks) {
    const parsed = plannedTaskSchema.safeParse(candidate);
    if (!parsed.success) continue;
    if (kept.some((task) => task.id === parsed.data.id || sameTitle(task.title, parsed.data.title))) continue;
    const assignee = parsed.data.assignee && isSeedTeammateRole(parsed.data.assignee) ? parsed.data.assignee : null;
    kept.push({ ...parsed.data, assignee });
    if (kept.length === MAX_PLANNED_TASKS) break;
  }

  const knownIds = new Set(kept.map((task) => task.id));
  const plan = kept.map((task) => ({
    ...task,
    dependsOn: [...new Set(task.dependsOn)].filter((id) => id !== task.id && knownIds.has(id)),
  }));
  const byId = new Map(plan.map((task) => [task.id, task]));
  const finished = new Set<string>();
  const visiting = new Set<string>();
  const isAcyclic = (id: string): boolean => {
    if (finished.has(id)) return true;
    if (visiting.has(id)) return false;
    visiting.add(id);
    const valid = byId.get(id)?.dependsOn.every(isAcyclic) ?? true;
    visiting.delete(id);
    if (valid) finished.add(id);
    return valid;
  };
  return plan.filter((task) => isAcyclic(task.id));
};

export const createKickoffService = (deps: KickoffServiceDeps) => {
  const now = deps.now ?? (() => new Date());

  const log = async (
    job: Pick<Job, "tenantId" | "id" | "projectId">,
    agentName: string,
    toolName: string,
    input: unknown,
    output: unknown,
    status: "success" | "error" = "success",
  ) => {
    await deps.actionLogs.append({
      tenantId: job.tenantId,
      agentName,
      toolName,
      input,
      output,
      status,
      correlationId: jobCorrelationId(job.id),
      projectId: job.projectId,
    });
  };

  const requireJob = async (tenantId: string, jobId: string): Promise<Job> => {
    const job = await deps.jobs.getByTenantAndId(tenantId, jobId);
    if (!job) throw new JobNotFoundError();
    return job;
  };

  const requireProject = async (tenantId: string, projectId: string) => {
    const project = await deps.projects.get(tenantId, projectId);
    if (!project) throw new ProjectNotFoundError();
    return project;
  };

  const requireArtifact = async (job: Job, artifactId: string | null, kind: "brief" | "sow"): Promise<ProjectArtifact> => {
    const artifact = artifactId
      ? (await deps.artifacts.listByProject(job.tenantId, job.projectId)).find((candidate) => candidate.id === artifactId)
      : undefined;
    if (!artifact || artifact.kind !== kind) {
      throw new JobConflictError(`The Job's ${kind === "sow" ? "SOW" : kind} is missing`);
    }
    return artifact;
  };

  /**
   * What the operator who started the Job has noted about the Project's Client.
   * A failure here never stops the kickoff: the draft goes ahead without notes.
   */
  const notesFor = async (job: Job, clientId: string): Promise<string | null> => {
    if (!deps.clients || !deps.clientNotes) return null;
    try {
      const client = await deps.clients.get(job.tenantId, clientId);
      if (!client) return null;
      return await deps.clientNotes({ tenantId: job.tenantId, userId: job.startedBy, clientName: client.name });
    } catch (error) {
      const kind =
        error instanceof Error && /^[A-Za-z_$][A-Za-z0-9_$]{0,59}$/.test(error.name) ? error.name : "unknown error";
      console.error(`[jobs] client notes unavailable: ${kind}`);
      return null;
    }
  };

  /** Moves the Job to `state` unless it has already finished. */
  const moveTo = async (job: Job, state: Job["state"]) => {
    if (job.state === state || isFinishedJobState(job.state)) return job;
    return (
      (await deps.jobs.update(job.tenantId, job.id, { state }, {
        states: ["queued", "drafting_brief", "drafting_sow", "awaiting_approval", "creating_tasks"],
      })) ?? (await requireJob(job.tenantId, job.id))
    );
  };

  return {
    start: async ({
      tenantId,
      projectId,
      actorId,
      input,
    }: {
      tenantId: string;
      projectId: string;
      actorId: string;
      input: unknown;
    }): Promise<{ job: Job; created: boolean }> => {
      const parsed = startJobInputSchema.parse(input);
      await requireProject(tenantId, projectId);

      const { job, created } = await deps.jobs.create({
        tenantId,
        projectId,
        description: parsed.description,
        requestKey: parsed.requestKey ?? null,
        startedBy: actorId,
      });
      if (!created) return { job, created };

      await log(job, actorId, "jobs.start", { projectId, description: parsed.description }, { jobId: job.id });

      try {
        const runId = await deps.runs.start({ tenantId, jobId: job.id });
        const saved = await deps.jobs.update(tenantId, job.id, { runId }, { unset: ["runId"] });
        return { job: saved ?? (await requireJob(tenantId, job.id)), created };
      } catch (error) {
        const failed = await deps.jobs.update(
          tenantId,
          job.id,
          { state: "failed", error: "The kickoff could not start." },
          { states: ["queued"] },
        );
        await log(job, actorId, "jobs.start", { projectId }, { error: errorMessage(error) }, "error");
        return { job: failed ?? (await requireJob(tenantId, job.id)), created };
      }
    },

    get: (tenantId: string, jobId: string) => deps.jobs.getByTenantAndId(tenantId, jobId),

    listByProject: (tenantId: string, projectId: string) =>
      deps.jobs.listByProject(tenantId, projectId, JOB_LIST_LIMIT),

    /** Step 1: the Tech Lead's brief, saved as a Project artifact. Safe to retry. */
    draftBrief: async (tenantId: string, jobId: string): Promise<Job> => {
      let job = await requireJob(tenantId, jobId);
      if (job.briefArtifactId || isFinishedJobState(job.state)) return job;
      job = await moveTo(job, "drafting_brief");
      const project = await requireProject(tenantId, job.projectId);

      const brief = await deps.writer.writeBrief({
        projectName: project.name,
        description: job.description,
        clientNotes: await notesFor(job, project.clientId),
      });
      const artifact = await deps.artifacts.createProjectBrief({
        tenantId,
        projectId: job.projectId,
        title: brief.title,
        body: brief.body,
        structuredBrief: brief.structuredBrief,
        correlationId: jobCorrelationId(job.id),
        actorName: "tech-lead",
      });
      return (
        (await deps.jobs.update(tenantId, jobId, { briefArtifactId: artifact.id }, { unset: ["briefArtifactId"] })) ??
        (await requireJob(tenantId, jobId))
      );
    },

    /** Step 2: a draft SOW built on the brief. Safe to retry. */
    draftSow: async (tenantId: string, jobId: string): Promise<Job> => {
      let job = await requireJob(tenantId, jobId);
      if (job.sowArtifactId || isFinishedJobState(job.state)) return job;
      const brief = await requireArtifact(job, job.briefArtifactId, "brief");
      job = await moveTo(job, "drafting_sow");
      const project = await requireProject(tenantId, job.projectId);

      const sow = await deps.writer.writeSow({
        projectName: project.name,
        description: job.description,
        brief: { title: brief.title, body: brief.body },
        clientNotes: await notesFor(job, project.clientId),
      });
      const artifact = await deps.artifacts.generateSOW({
        tenantId,
        projectId: job.projectId,
        title: sow.title,
        body: sow.body,
        correlationId: jobCorrelationId(job.id),
        actorName: "project-manager",
      });
      return (
        (await deps.jobs.update(tenantId, jobId, { sowArtifactId: artifact.id }, { unset: ["sowArtifactId"] })) ??
        (await requireJob(tenantId, jobId))
      );
    },

    /** Step 3: the SOW waits for an operator. The workflow's hook already exists. */
    markAwaitingApproval: async (tenantId: string, jobId: string): Promise<Job> => {
      const job = await requireJob(tenantId, jobId);
      if (job.decision) return job;
      return moveTo(job, "awaiting_approval");
    },

    /**
     * An operator approves or denies the draft SOW. The decision is saved on
     * the Job first, so a second click gets a conflict, then handed to the
     * workflow. Approving here does not send anything to the Client: sending
     * the SOW still goes through its own policy gate.
     */
    decide: async ({
      tenantId,
      jobId,
      decision,
      actorId,
    }: {
      tenantId: string;
      jobId: string;
      decision: JobDecision;
      actorId: string;
    }): Promise<Job> => {
      const job = await requireJob(tenantId, jobId);
      if (job.state !== "awaiting_approval" || job.decision) {
        throw new JobConflictError("This Job isn't waiting for a decision.");
      }
      const decided = await deps.jobs.update(
        tenantId,
        jobId,
        {
          decision: { decision, decidedBy: actorId, decidedAt: now().toISOString() },
          state: decision === "approve" ? "creating_tasks" : "denied",
        },
        { states: ["awaiting_approval"], unset: ["decision"] },
      );
      if (!decided) throw new JobConflictError("This Job isn't waiting for a decision.");

      try {
        await deps.runs.resumeApproval(jobId, { decision, decidedBy: actorId });
      } catch (error) {
        if (!(error instanceof JobApprovalNotDeliveredError)) {
          // The decision may already be with the workflow. Rolling back or
          // sending it again could undo or repeat it, so keep it and log.
          await log(
            job,
            actorId,
            "jobs.decide",
            { decision, sowArtifactId: job.sowArtifactId },
            { state: decided.state, warning: `Delivery not confirmed: ${errorMessage(error)}` },
          );
          return decided;
        }
        // Nothing was delivered. Put the Job back so the operator can try
        // again, but only if nothing has moved it on since.
        await deps.jobs.update(
          tenantId,
          jobId,
          { decision: null, state: "awaiting_approval" },
          { states: [decided.state] },
        );
        await log(job, actorId, "jobs.decide", { decision }, { error: errorMessage(error) }, "error");
        throw new JobApprovalUnavailableError();
      }
      await log(job, actorId, "jobs.decide", { decision, sowArtifactId: job.sowArtifactId }, { state: decided.state });
      return decided;
    },

    /**
     * Step 4: the Project Manager's Tasks for the approved SOW. The plan is
     * saved before any Task is made, and each Task is matched by title, so a
     * retry never makes a Task twice.
     */
    createTasks: async (tenantId: string, jobId: string): Promise<Job> => {
      let job = await requireJob(tenantId, jobId);
      if (job.decision?.decision !== "approve") {
        throw new JobConflictError("The SOW hasn't been approved.");
      }
      if (job.state === "completed") return job;
      job = await moveTo(job, "creating_tasks");

      if (!job.plannedTasks) {
        const sow = await requireArtifact(job, job.sowArtifactId, "sow");
        const project = await requireProject(tenantId, job.projectId);
        const planned = normalizePlannedTasks(
          await deps.writer.planTasks({ projectName: project.name, sow: { title: sow.title, body: sow.body } }),
        );
        if (planned.length === 0) throw new Error("The Project Manager planned no Tasks.");
        job =
          (await deps.jobs.update(tenantId, jobId, { plannedTasks: planned }, { unset: ["plannedTasks"] })) ??
          (await requireJob(tenantId, jobId));
      }

      const taskIds: string[] = [];
      for (const planned of job.plannedTasks ?? []) {
        const existing = (await deps.tasks.listByProject(tenantId, job.projectId)).find((task) =>
          sameTitle(task.title, planned.title),
        );
        const task =
          existing ??
          (await deps.tasks.create({
            tenantId,
            projectId: job.projectId,
            title: planned.title,
            description: planned.description,
            assignee: planned.assignee,
            correlationId: jobCorrelationId(job.id),
            actorName: "project-manager",
          }));
        taskIds.push(task.id);
      }
      return (await deps.jobs.update(tenantId, jobId, { taskIds })) ?? (await requireJob(tenantId, jobId));
    },

    complete: async (tenantId: string, jobId: string): Promise<Job> => {
      const job = await requireJob(tenantId, jobId);
      const done =
        (await deps.jobs.update(tenantId, jobId, { state: "completed", error: null }, { states: ["creating_tasks"] })) ?? job;
      if (done.state === "completed" && job.state !== "completed") {
        await log(done, KICKOFF_AGENT, "jobs.complete", { jobId }, { taskIds: done.taskIds });
      }
      return done;
    },

    markDenied: async (tenantId: string, jobId: string): Promise<Job> => {
      const job = await requireJob(tenantId, jobId);
      return moveTo(job, "denied");
    },

    markFailed: async (tenantId: string, jobId: string, message: string): Promise<Job> => {
      const job = await requireJob(tenantId, jobId);
      if (isFinishedJobState(job.state)) return job;
      const failed =
        (await deps.jobs.update(tenantId, jobId, { state: "failed", error: message.slice(0, 500) }, {
          states: ["queued", "drafting_brief", "drafting_sow", "awaiting_approval", "creating_tasks"],
        })) ?? job;
      await log(job, KICKOFF_AGENT, "jobs.fail", { jobId, state: job.state }, { error: message.slice(0, 500) }, "error");
      return failed;
    },
  };
};
