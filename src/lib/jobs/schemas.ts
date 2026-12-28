import { z } from "zod";

/**
 * Where a Job stands. A Job is one run of the one-step kickoff for a Project:
 * brief, then SOW, then the operator's approval, then Tasks.
 */
export const jobStateSchema = z.enum([
  "queued",
  "drafting_brief",
  "drafting_sow",
  "awaiting_approval",
  "creating_tasks",
  "completed",
  "denied",
  "failed",
]);

export const jobDecisionSchema = z.enum(["approve", "deny"]);

export const JOB_DESCRIPTION_MAX_LENGTH = 4000;
export const MAX_PLANNED_TASKS = 12;

export const startJobInputSchema = z.object({
  description: z
    .string()
    .trim()
    .min(1, "Describe the job in a sentence or two.")
    .max(JOB_DESCRIPTION_MAX_LENGTH, `Keep the description under ${JOB_DESCRIPTION_MAX_LENGTH} characters.`),
  /** Sent by the form once per submit, so a double click starts one Job. */
  requestKey: z.string().trim().min(8).max(100).optional(),
});

export const decideJobInputSchema = z.object({
  decision: jobDecisionSchema,
});

/** Stable within a saved plan and used only by its dependency references. */
export const plannedTaskIdSchema = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/)
  .min(1)
  .max(80);

/** One Task the Project Manager planned from the approved SOW. */
export const plannedTaskSchema = z.object({
  id: plannedTaskIdSchema,
  phase: z.string().trim().min(1).max(120),
  title: z.string().trim().min(1).max(200),
  description: z.string().trim().max(2000),
  dependsOn: z.array(plannedTaskIdSchema).max(MAX_PLANNED_TASKS),
  acceptanceCriteria: z.array(z.string().trim().min(1).max(1000)).max(12),
  assignee: z.string().trim().min(1).nullable(),
});

export const jobSchema = z.object({
  id: z.string().min(1),
  tenantId: z.string().min(1),
  projectId: z.string().min(1),
  description: z.string().min(1),
  requestKey: z.string().nullable(),
  state: jobStateSchema,
  startedBy: z.string().min(1),
  runId: z.string().nullable(),
  briefArtifactId: z.string().nullable(),
  sowArtifactId: z.string().nullable(),
  /** Saved before any Task is created, so a retried step creates the same Tasks. */
  plannedTasks: z.array(plannedTaskSchema).nullable(),
  taskIds: z.array(z.string()),
  decision: z
    .object({
      decision: jobDecisionSchema,
      decidedBy: z.string().min(1),
      decidedAt: z.string().min(1),
    })
    .nullable(),
  error: z.string().nullable(),
  createdAt: z.string().min(1),
  updatedAt: z.string().min(1),
});

export type JobState = z.infer<typeof jobStateSchema>;
export type JobDecision = z.infer<typeof jobDecisionSchema>;
export type StartJobInput = z.infer<typeof startJobInputSchema>;
export type PlannedTask = z.infer<typeof plannedTaskSchema>;
export type Job = z.infer<typeof jobSchema>;

/** States a Job never leaves. */
export const FINISHED_JOB_STATES: readonly JobState[] = ["completed", "denied", "failed"];

export const isFinishedJobState = (state: JobState): boolean =>
  FINISHED_JOB_STATES.includes(state);
