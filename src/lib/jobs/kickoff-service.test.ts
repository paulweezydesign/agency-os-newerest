import { describe, expect, it, vi } from "vitest";
import { createInMemoryAgentActionLogRepository } from "@/lib/agent-action-logs/agent-action-log-repository";
import { createInMemoryClientRepository } from "@/lib/clients/client-repository";
import { createClientService } from "@/lib/clients/client-service";
import { createInMemoryArtifactRepository } from "@/lib/project-artifacts/artifact-repository";
import { createArtifactService } from "@/lib/project-artifacts/artifact-service";
import { createInMemoryBudgetAlertRepository } from "@/lib/projects/budget-alert-repository";
import { createInMemoryProjectRepository } from "@/lib/projects/project-repository";
import { createProjectService } from "@/lib/projects/project-service";
import { createInMemoryTaskRepository } from "@/lib/tasks/task-repository";
import { createTaskService } from "@/lib/tasks/task-service";
import { createInMemoryJobRepository } from "./job-repository";
import {
  JobApprovalNotDeliveredError,
  JobApprovalUnavailableError,
  JobConflictError,
  createKickoffService,
  jobCorrelationId,
  normalizePlannedTasks,
  type KickoffRuns,
} from "./kickoff-service";
import type { ClientNotesReader } from "./client-notes-for-job";
import type { KickoffWriter } from "./kickoff-writer";

const TENANT = "tenant-synthetic";

const setup = async (
  overrides: { writer?: Partial<KickoffWriter>; runs?: Partial<KickoffRuns>; clientNotes?: ClientNotesReader } = {},
) => {
  const clients = createClientService(createInMemoryClientRepository());
  const projects = createProjectService(
    createInMemoryProjectRepository(),
    clients,
    createInMemoryBudgetAlertRepository(),
  );
  const actionLogs = createInMemoryAgentActionLogRepository();
  const artifacts = createArtifactService(createInMemoryArtifactRepository(), projects, actionLogs, {
    request: vi.fn(),
  });
  const tasks = createTaskService(createInMemoryTaskRepository(), projects, actionLogs);
  const client = await clients.create({ tenantId: TENANT, name: "Synthetic Dental" });
  const project = await projects.create({
    tenantId: TENANT,
    clientId: client.id,
    name: "Clinic website",
    budget: 8000,
    timelineStart: "2027-01-05",
    timelineEnd: "2027-03-01",
  });
  const writer: KickoffWriter = {
    writeBrief: vi.fn(async () => ({ title: "Clinic website brief", body: "Goal: online booking." })),
    writeSow: vi.fn(async () => ({ title: "Clinic website SOW", body: "Deliverables: five pages and booking." })),
    planTasks: vi.fn(async () => [
      {
        id: "design-homepage",
        phase: "Design",
        title: "Design the homepage",
        description: "Hero, services, booking call to action.",
        dependsOn: [],
        acceptanceCriteria: ["The homepage includes the clinic services and a booking call to action."],
        assignee: "design",
      },
      {
        id: "build-booking",
        phase: "Build",
        title: "Build the booking form",
        description: "Form posts to the clinic's calendar.",
        dependsOn: ["design-homepage"],
        acceptanceCriteria: ["A valid booking request reaches the clinic calendar."],
        assignee: "frontend",
      },
      {
        id: "test-mobile-booking",
        phase: "Quality assurance",
        title: "Test booking on mobile",
        description: "Every page on a small screen.",
        dependsOn: ["build-booking"],
        acceptanceCriteria: ["Booking can be completed at a phone viewport without horizontal overflow."],
        assignee: "qa",
      },
    ]),
    ...overrides.writer,
  };
  const runs: KickoffRuns = {
    start: vi.fn(async () => "run-synthetic"),
    resumeApproval: vi.fn(async () => undefined),
    ...overrides.runs,
  };
  const jobs = createInMemoryJobRepository();
  const service = createKickoffService({
    jobs,
    projects,
    artifacts,
    tasks,
    actionLogs,
    writer,
    runs,
    now: () => new Date("2027-01-05T17:00:00.000Z"),
    ...(overrides.clientNotes ? { clients, clientNotes: overrides.clientNotes } : {}),
  });
  return { service, jobs, tasks, artifacts, actionLogs, writer, runs, project };
};

const startJob = async (ctx: Awaited<ReturnType<typeof setup>>, requestKey?: string) =>
  ctx.service.start({
    tenantId: TENANT,
    projectId: ctx.project.id,
    actorId: "user-operator",
    input: { description: "Five-page site for a dental clinic with online booking.", requestKey },
  });

/** Runs the workflow's steps up to the approval wait. */
const runToApproval = async (ctx: Awaited<ReturnType<typeof setup>>) => {
  const { job } = await startJob(ctx);
  await ctx.service.draftBrief(TENANT, job.id);
  await ctx.service.draftSow(TENANT, job.id);
  return ctx.service.markAwaitingApproval(TENANT, job.id);
};

describe("kickoff service", () => {
  it("starts a Job, starts its workflow run and saves the run id", async () => {
    const ctx = await setup();
    const { job, created } = await startJob(ctx);

    expect(created).toBe(true);
    expect(job).toMatchObject({ state: "queued", runId: "run-synthetic", startedBy: "user-operator" });
    expect(ctx.runs.start).toHaveBeenCalledWith({ tenantId: TENANT, jobId: job.id });
  });

  it("starts one Job for a repeated request key", async () => {
    const ctx = await setup();
    const first = await startJob(ctx, "request-key-synthetic");
    const second = await startJob(ctx, "request-key-synthetic");

    expect(second).toEqual({ job: first.job, created: false });
    expect(ctx.runs.start).toHaveBeenCalledTimes(1);
  });

  it("refuses a Project of another tenant", async () => {
    const ctx = await setup();
    await expect(
      ctx.service.start({ tenantId: "tenant-other", projectId: ctx.project.id, actorId: "u", input: { description: "x" } }),
    ).rejects.toMatchObject({ name: "ProjectNotFoundError" });
  });

  it("marks the Job failed when the workflow can't start", async () => {
    const ctx = await setup({ runs: { start: vi.fn(async () => { throw new Error("workflow unavailable"); }) } });
    const { job } = await startJob(ctx);

    expect(job).toMatchObject({ state: "failed", error: "The kickoff could not start.", runId: null });
  });

  it("drafts the brief and SOW as Project artifacts, once each, and waits for approval", async () => {
    const ctx = await setup();
    const job = await runToApproval(ctx);
    // A retried step does nothing new.
    await ctx.service.draftBrief(TENANT, job.id);
    await ctx.service.draftSow(TENANT, job.id);

    const artifacts = await ctx.artifacts.listByProject(TENANT, ctx.project.id);
    expect(artifacts.map((artifact) => artifact.kind).sort()).toEqual(["brief", "sow"]);
    expect(job).toMatchObject({
      state: "awaiting_approval",
      briefArtifactId: artifacts.find((artifact) => artifact.kind === "brief")!.id,
      sowArtifactId: artifacts.find((artifact) => artifact.kind === "sow")!.id,
    });
    expect(ctx.writer.writeBrief).toHaveBeenCalledTimes(1);
    expect(ctx.writer.writeSow).toHaveBeenCalledWith(
      expect.objectContaining({ brief: { title: "Clinic website brief", body: "Goal: online booking." } }),
    );
  });

  it("persists the writer's structured brief sections", async () => {
    const structuredBrief = {
      objectives: ["Online booking"],
      deliverables: ["Five-page site"],
      constraints: ["Existing domain"],
      assumptions: ["Copy supplied"],
      risks: ["Calendar access"],
      unansweredQuestions: ["Launch date?"],
    };
    const ctx = await setup({
      writer: {
        writeBrief: vi.fn(async () => ({
          title: "Clinic website brief",
          body: "Non-canonical body",
          structuredBrief,
        })),
      },
    });
    const { job } = await startJob(ctx);
    await ctx.service.draftBrief(TENANT, job.id);

    const [brief] = await ctx.artifacts.listByProject(TENANT, ctx.project.id);
    expect(brief).toMatchObject({ kind: "brief", structuredBrief });
    expect(brief?.body).toContain("Objectives\n- Online booking");
    expect(brief?.body).toContain("Unanswered questions\n- Launch date?");
  });

  it("records a brief and SOW whose audit entries cannot be written, and goes on", async () => {
    const ctx = await setup();
    const append = ctx.actionLogs.append.bind(ctx.actionLogs);
    const failing = vi.spyOn(ctx.actionLogs, "append").mockImplementation(async (entry) => {
      if (entry.status !== "success" || !["createProjectBrief", "generateSOW"].includes(entry.toolName)) return append(entry);
      throw Object.assign(new Error("connect to db-host:27017 failed"), { name: "MongoNetworkError" });
    });
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);

    const job = await runToApproval(ctx);
    const lines = logged.mock.calls.flat();
    failing.mockRestore();
    logged.mockRestore();

    // The steps did not fail, so the workflow retries nothing and drafts each once.
    const artifacts = await ctx.artifacts.listByProject(TENANT, ctx.project.id);
    expect(artifacts.map((artifact) => artifact.kind).sort()).toEqual(["brief", "sow"]);
    expect(job).toMatchObject({
      state: "awaiting_approval",
      briefArtifactId: artifacts.find((artifact) => artifact.kind === "brief")!.id,
      sowArtifactId: artifacts.find((artifact) => artifact.kind === "sow")!.id,
    });
    expect(ctx.writer.writeBrief).toHaveBeenCalledTimes(1);
    expect(lines).toEqual([
      `[project-artifacts] artifact ${job.briefArtifactId} is stored, but the createProjectBrief entry failed: MongoNetworkError`,
      `[project-artifacts] artifact ${job.sowArtifactId} is stored, but the generateSOW entry failed: MongoNetworkError`,
    ]);
  });

  it("drafts the brief and SOW from the starting operator's notes about the Project's Client", async () => {
    const clientNotes = vi.fn<ClientNotesReader>(async () => "Preferences:\n- Hates purple");
    const ctx = await setup({ clientNotes });
    await runToApproval(ctx);

    expect(clientNotes).toHaveBeenCalledWith({ tenantId: TENANT, userId: "user-operator", clientName: "Synthetic Dental" });
    expect(ctx.writer.writeBrief).toHaveBeenCalledWith(
      expect.objectContaining({ clientNotes: "Preferences:\n- Hates purple" }),
    );
    expect(ctx.writer.writeSow).toHaveBeenCalledWith(
      expect.objectContaining({ clientNotes: "Preferences:\n- Hates purple" }),
    );
  });

  it("drafts without notes when none can be read, and logs only the error's class", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const ctx = await setup({
      clientNotes: async () => {
        throw new TypeError("secret-marker");
      },
    });
    const job = await runToApproval(ctx);

    expect(job.state).toBe("awaiting_approval");
    expect(ctx.writer.writeBrief).toHaveBeenCalledWith(expect.objectContaining({ clientNotes: null }));
    expect(error).toHaveBeenCalledWith("[jobs] client notes unavailable: TypeError");
    expect(JSON.stringify(error.mock.calls)).not.toContain("secret-marker");
  });

  it("drafts from the job description alone when no notes reader is set", async () => {
    const ctx = await setup();
    await runToApproval(ctx);
    expect(ctx.writer.writeBrief).toHaveBeenCalledWith(expect.objectContaining({ clientNotes: null }));
  });

  it("records the approval, hands it to the workflow and refuses a second decision", async () => {
    const ctx = await setup();
    const waiting = await runToApproval(ctx);

    const decided = await ctx.service.decide({ tenantId: TENANT, jobId: waiting.id, decision: "approve", actorId: "user-operator" });

    expect(decided).toMatchObject({
      state: "creating_tasks",
      decision: { decision: "approve", decidedBy: "user-operator", decidedAt: "2027-01-05T17:00:00.000Z" },
    });
    expect(ctx.runs.resumeApproval).toHaveBeenCalledWith(waiting.id, { decision: "approve", decidedBy: "user-operator" });
    await expect(
      ctx.service.decide({ tenantId: TENANT, jobId: waiting.id, decision: "deny", actorId: "user-operator" }),
    ).rejects.toBeInstanceOf(JobConflictError);
  });

  it("refuses a decision before the SOW is waiting", async () => {
    const ctx = await setup();
    const { job } = await startJob(ctx);
    await expect(
      ctx.service.decide({ tenantId: TENANT, jobId: job.id, decision: "approve", actorId: "user-operator" }),
    ).rejects.toBeInstanceOf(JobConflictError);
  });

  it("puts the Job back to waiting when the workflow can't take the decision", async () => {
    const ctx = await setup({
      runs: { resumeApproval: vi.fn(async () => { throw new JobApprovalNotDeliveredError(); }) },
    });
    const waiting = await runToApproval(ctx);

    await expect(
      ctx.service.decide({ tenantId: TENANT, jobId: waiting.id, decision: "approve", actorId: "user-operator" }),
    ).rejects.toBeInstanceOf(JobApprovalUnavailableError);
    expect(await ctx.service.get(TENANT, waiting.id)).toMatchObject({ state: "awaiting_approval", decision: null });
  });

  it("keeps the decision when delivery may have landed", async () => {
    const ctx = await setup({ runs: { resumeApproval: vi.fn(async () => { throw new Error("socket hang up"); }) } });
    const waiting = await runToApproval(ctx);

    const decided = await ctx.service.decide({
      tenantId: TENANT,
      jobId: waiting.id,
      decision: "approve",
      actorId: "user-operator",
    });
    expect(decided).toMatchObject({ state: "creating_tasks", decision: { decision: "approve" } });
    expect(await ctx.service.get(TENANT, waiting.id)).toMatchObject({ state: "creating_tasks" });
  });

  it("doesn't rewind a Job the workflow already moved on", async () => {
    let ctx: Awaited<ReturnType<typeof setup>>;
    const resumeApproval = vi.fn(async (jobId: string) => {
      // The workflow took the decision and finished before the refusal came back.
      await ctx.service.createTasks(TENANT, jobId);
      await ctx.service.complete(TENANT, jobId);
      throw new JobApprovalNotDeliveredError();
    });
    ctx = await setup({ runs: { resumeApproval } });
    const waiting = await runToApproval(ctx);

    await expect(
      ctx.service.decide({ tenantId: TENANT, jobId: waiting.id, decision: "approve", actorId: "user-operator" }),
    ).rejects.toBeInstanceOf(JobApprovalUnavailableError);
    expect(await ctx.service.get(TENANT, waiting.id)).toMatchObject({ state: "completed" });
  });

  it("creates the planned Tasks once, even when the step runs again", async () => {
    const ctx = await setup();
    const waiting = await runToApproval(ctx);
    await ctx.service.decide({ tenantId: TENANT, jobId: waiting.id, decision: "approve", actorId: "user-operator" });

    await ctx.service.createTasks(TENANT, waiting.id);
    await ctx.service.createTasks(TENANT, waiting.id);
    const done = await ctx.service.complete(TENANT, waiting.id);

    const tasks = await ctx.tasks.listByProject(TENANT, ctx.project.id);
    expect(tasks.map((task) => task.title).sort()).toEqual([
      "Build the booking form",
      "Design the homepage",
      "Test booking on mobile",
    ]);
    expect(tasks.find((task) => task.title === "Design the homepage")!.assignee).toBe("design");
    expect(done).toMatchObject({
      state: "completed",
      taskIds: expect.arrayContaining(tasks.map((task) => task.id)),
      plannedTasks: [
        expect.objectContaining({ id: "design-homepage", phase: "Design", dependsOn: [] }),
        expect.objectContaining({ id: "build-booking", phase: "Build", dependsOn: ["design-homepage"] }),
        expect.objectContaining({
          id: "test-mobile-booking",
          dependsOn: ["build-booking"],
          acceptanceCriteria: ["Booking can be completed at a phone viewport without horizontal overflow."],
        }),
      ],
    });
    expect(ctx.writer.planTasks).toHaveBeenCalledTimes(1);
  });

  it("reuses a Task the Project already has with the same title", async () => {
    const ctx = await setup();
    const existing = await ctx.tasks.create({
      tenantId: TENANT,
      projectId: ctx.project.id,
      title: "design  the HOMEPAGE",
      correlationId: "c",
      actorName: "operator",
    });
    const waiting = await runToApproval(ctx);
    await ctx.service.decide({ tenantId: TENANT, jobId: waiting.id, decision: "approve", actorId: "user-operator" });
    const job = await ctx.service.createTasks(TENANT, waiting.id);

    expect(job.taskIds).toContain(existing.id);
    expect(await ctx.tasks.listByProject(TENANT, ctx.project.id)).toHaveLength(3);
  });

  it("creates no Tasks for a denied SOW", async () => {
    const ctx = await setup();
    const waiting = await runToApproval(ctx);
    await ctx.service.decide({ tenantId: TENANT, jobId: waiting.id, decision: "deny", actorId: "user-operator" });

    await expect(ctx.service.createTasks(TENANT, waiting.id)).rejects.toBeInstanceOf(JobConflictError);
    expect(await ctx.service.markDenied(TENANT, waiting.id)).toMatchObject({ state: "denied" });
    expect(await ctx.tasks.listByProject(TENANT, ctx.project.id)).toEqual([]);
  });

  it("marks a failed Job with the message the workflow gives, and logs it under the Job", async () => {
    const ctx = await setup();
    const { job } = await startJob(ctx);
    const failed = await ctx.service.markFailed(TENANT, job.id, "The Tech Lead couldn't draft the brief.");

    expect(failed).toMatchObject({ state: "failed", error: "The Tech Lead couldn't draft the brief." });
    const logged = await ctx.actionLogs.listByCorrelationId(TENANT, jobCorrelationId(job.id));
    expect(logged.map((entry) => entry.toolName)).toEqual(["jobs.start", "jobs.fail"]);
    // A finished Job stays as it is.
    expect(await ctx.service.markFailed(TENANT, job.id, "again")).toMatchObject({ error: "The Tech Lead couldn't draft the brief." });
  });
});

describe("normalizePlannedTasks", () => {
  const task = (id: string, title: string, overrides = {}) => ({
    id,
    phase: "Delivery",
    title,
    description: "",
    dependsOn: [],
    acceptanceCriteria: ["The requested outcome is demonstrable."],
    assignee: null,
    ...overrides,
  });

  it("drops repeated ids or titles and unknown assignees and keeps at most 12", () => {
    const planned = normalizePlannedTasks([
      task("write-copy", "Write copy", { assignee: "nurture" }),
      task("copy-duplicate", "write   COPY"),
      task("write-copy", "A duplicate id"),
      task("ship", "Ship it", { assignee: "ceo" }),
      task("invalid", ""),
      ...Array.from({ length: 20 }, (_, index) => task(`task-${index}`, `Task ${index}`)),
    ]);

    expect(planned).toHaveLength(12);
    expect(planned[0]).toMatchObject({ id: "write-copy", title: "Write copy", assignee: "nurture" });
    expect(planned[1]).toMatchObject({ id: "ship", title: "Ship it", assignee: null });
  });

  it("drops self, duplicate and unknown references and excludes dependency cycles", () => {
    const planned = normalizePlannedTasks([
      task("design", "Design", { dependsOn: ["design", "missing", "design"] }),
      task("build", "Build", { dependsOn: ["design", "design", "qa"] }),
      task("qa", "Test", { dependsOn: ["build"] }),
      task("independent", "Write documentation"),
    ]);

    expect(planned).toEqual([
      expect.objectContaining({ id: "design", dependsOn: [] }),
      expect.objectContaining({ id: "independent", dependsOn: [] }),
    ]);
  });
});
