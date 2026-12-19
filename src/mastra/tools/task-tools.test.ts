import { afterEach, describe, expect, it, vi } from "vitest";
import { RequestContext } from "@mastra/core/request-context";
import {
  createInMemoryAgentActionLogRepository,
  type AgentActionLogRepository,
} from "@/lib/agent-action-logs/agent-action-log-repository";
import { createInMemoryClientRepository } from "@/lib/clients/client-repository";
import { createClientService } from "@/lib/clients/client-service";
import { createInMemoryBudgetAlertRepository } from "@/lib/projects/budget-alert-repository";
import { createInMemoryProjectRepository } from "@/lib/projects/project-repository";
import { createProjectService } from "@/lib/projects/project-service";
import { createInMemoryTaskRepository } from "@/lib/tasks/task-repository";
import {
  createTaskService,
  ProjectNotFoundError,
  TaskNotFoundError,
  TaskSavedWithoutAuditEntryError,
} from "@/lib/tasks/task-service";
import {
  PROJECT_MANAGER_AGENT_NAME,
  createAssignTaskTool,
  createCreateTaskTool,
  createListTasksTool,
  assignTaskInputSchema,
  createTaskToolInputSchema,
  listTasksInputSchema,
} from "./task-tools";

const createDeps = async () => {
  const clients = createClientService(createInMemoryClientRepository());
  const projects = createProjectService(
    createInMemoryProjectRepository(),
    clients,
    createInMemoryBudgetAlertRepository(),
  );
  const actionLogs = createInMemoryAgentActionLogRepository();
  const taskService = createTaskService(
    createInMemoryTaskRepository(),
    projects,
    actionLogs,
  );
  const client = await clients.create({
    tenantId: "tenant-default",
    name: "Acme Co",
  });
  const project = await projects.create({
    tenantId: "tenant-default",
    clientId: client.id,
    name: "Website redesign",
    budget: 10000,
    timelineStart: "2026-09-01",
    timelineEnd: "2026-12-01",
  });

  return { taskService, actionLogs, project };
};

const withContext = (tenantId: string, correlationId: string) => {
  const requestContext = new RequestContext();
  requestContext.set("tenantId", tenantId);
  requestContext.set("correlationId", correlationId);
  // Unit tests only need requestContext; cast past Mastra's observe requirement.
  return { requestContext } as never;
};

describe("project-manager task tool schemas", () => {
  it("rejects invalid listTasks and createTask input", () => {
    expect(() => listTasksInputSchema.parse({})).toThrow();
    expect(() => listTasksInputSchema.parse({ projectId: "" })).toThrow();
    expect(() =>
      createTaskToolInputSchema.parse({ projectId: "p1", title: "  " }),
    ).toThrow();
  });

  it("accepts valid createTask input", () => {
    expect(
      createTaskToolInputSchema.parse({
        projectId: "p1",
        title: "Draft brief",
        description: "Scope",
      }),
    ).toEqual({
      projectId: "p1",
      title: "Draft brief",
      description: "Scope",
    });
  });
});

describe("project-manager task tools", () => {
  it("lists tasks and logs AgentActionLog with correlationId", async () => {
    const { taskService, actionLogs, project } = await createDeps();
    await taskService.create({
      tenantId: "tenant-default",
      projectId: project.id,
      title: "Existing task",
      correlationId: "seed-corr",
      actorName: "agent-operator",
    });

    const listTasks = createListTasksTool({ taskService, actionLogs });
    const result = await listTasks.execute!(
      { projectId: project.id },
      withContext("tenant-default", "corr-list-1"),
    );

    expect(result).toMatchObject({
      tasks: [{ title: "Existing task", projectId: project.id }],
    });

    const logs = await actionLogs.listByCorrelationId(
      "tenant-default",
      "corr-list-1",
    );
    expect(logs).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          agentName: PROJECT_MANAGER_AGENT_NAME,
          toolName: "listTasks",
          status: "success",
          correlationId: "corr-list-1",
          projectId: project.id,
        }),
      ]),
    );
  });

  it("creates a task via TaskService and logs AgentActionLog", async () => {
    const { taskService, actionLogs, project } = await createDeps();
    const createTask = createCreateTaskTool({ taskService, actionLogs });

    const result = await createTask.execute!(
      {
        projectId: project.id,
        title: "Write research brief",
        description: "Competitor scan",
      },
      withContext("tenant-default", "corr-create-1"),
    );

    expect(result).toMatchObject({
      task: {
        title: "Write research brief",
        description: "Competitor scan",
        status: "todo",
        projectId: project.id,
      },
    });

    const listed = await taskService.listByProject(
      "tenant-default",
      project.id,
    );
    expect(listed).toHaveLength(1);

    const logs = await actionLogs.listByCorrelationId(
      "tenant-default",
      "corr-create-1",
    );
    expect(logs).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          agentName: PROJECT_MANAGER_AGENT_NAME,
          toolName: "createTask",
          status: "success",
          correlationId: "corr-create-1",
          projectId: project.id,
        }),
      ]),
    );
  });

  it("returns the existing Task instead of creating one with the same title", async () => {
    const { taskService, actionLogs, project } = await createDeps();
    const createTask = createCreateTaskTool({ taskService, actionLogs });
    const first = (await createTask.execute!(
      { projectId: project.id, title: "Logo refresh" },
      withContext("tenant-default", "corr-dup-1"),
    )) as { task: { id: string } };
    const second = await createTask.execute!(
      { projectId: project.id, title: "  logo   Refresh " },
      withContext("tenant-default", "corr-dup-2"),
    );
    expect(second).toEqual({
      task: expect.objectContaining({ id: first.task.id }),
      existing: true,
    });
    expect(await taskService.listByProject("tenant-default", project.id)).toHaveLength(1);
  });

  it("creates a Task already assigned to a teammate", async () => {
    const { taskService, actionLogs, project } = await createDeps();
    const createTask = createCreateTaskTool({ taskService, actionLogs });
    await expect(
      createTask.execute!(
        { projectId: project.id, title: "Color palette", assignee: "design" },
        withContext("tenant-default", "corr-assign-new"),
      ),
    ).resolves.toMatchObject({ task: { assignee: "design" } });
  });

  it("assigns an existing Task to a teammate and logs it", async () => {
    const { taskService, actionLogs, project } = await createDeps();
    const task = await taskService.create({
      tenantId: "tenant-default",
      projectId: project.id,
      title: "Homepage redesign",
      correlationId: "seed",
      actorName: "admin",
    });
    const assignTask = createAssignTaskTool({ taskService, actionLogs });
    await expect(
      assignTask.execute!(
        { taskId: task.id, assignee: "frontend" },
        withContext("tenant-default", "corr-assign-1"),
      ),
    ).resolves.toMatchObject({ task: { id: task.id, assignee: "frontend" } });
    expect(await actionLogs.listByCorrelationId("tenant-default", "corr-assign-1")).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ toolName: "assignTask", status: "success", taskId: task.id }),
      ]),
    );
  });

  it("refuses an assignee who is not a teammate", () => {
    expect(assignTaskInputSchema.safeParse({ taskId: "t1", assignee: "bob@example.com" }).success).toBe(false);
    expect(assignTaskInputSchema.safeParse({ taskId: "t1", assignee: "spawned:brand-strategist" }).success).toBe(true);
  });
});

describe("project-manager task tools when the audit log cannot be written", () => {
  const KEPT =
    "The change was saved, but the audit log could not be written. Tell an administrator before repeating it.";

  /**
   * From here on every append fails as a database write does: a round trip
   * later, so a tool has to wait for it, and with a host in its message.
   */
  const failAppends = (actionLogs: AgentActionLogRepository) => {
    vi.spyOn(actionLogs, "append").mockImplementation(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
      throw Object.assign(new Error("connection to db.example.test:27017 closed"), { name: "MongoNetworkError" });
    });
    return vi.spyOn(console, "error").mockImplementation(() => undefined);
  };

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("createTask fails with the kept Task's error, not the error entry's", async () => {
    const { taskService, actionLogs, project } = await createDeps();
    const logged = failAppends(actionLogs);
    const createTask = createCreateTaskTool({ taskService, actionLogs });

    const failure = await createTask
      .execute!({ projectId: project.id, title: "Sitemap" }, withContext("tenant-default", "corr-down-1"))
      .then(() => undefined, (error: unknown) => error);

    expect(failure).toBeInstanceOf(TaskSavedWithoutAuditEntryError);
    expect(failure).toHaveProperty("message", KEPT);
    expect(await taskService.listByProject("tenant-default", project.id)).toMatchObject([{ title: "Sitemap" }]);
    expect(logged).toHaveBeenCalledWith(
      "[agents] project-manager createTask failed and its error entry was not written (correlation corr-down-1): MongoNetworkError",
    );
    expect(logged.mock.calls.join("\n")).not.toContain("db.example.test");
  });

  it("assignTask fails with the kept Task's error, not the error entry's", async () => {
    const { taskService, actionLogs, project } = await createDeps();
    const task = await taskService.create({
      tenantId: "tenant-default",
      projectId: project.id,
      title: "Sitemap",
      correlationId: "seed",
      actorName: "admin",
    });
    const logged = failAppends(actionLogs);
    const assignTask = createAssignTaskTool({ taskService, actionLogs });

    const failure = await assignTask
      .execute!({ taskId: task.id, assignee: "design" }, withContext("tenant-default", "corr-down-2"))
      .then(() => undefined, (error: unknown) => error);

    expect(failure).toBeInstanceOf(TaskSavedWithoutAuditEntryError);
    expect(failure).toHaveProperty("message", KEPT);
    expect(await taskService.get("tenant-default", task.id)).toMatchObject({ assignee: "design" });
    expect(logged).toHaveBeenCalledWith(
      "[agents] project-manager assignTask failed and its error entry was not written (correlation corr-down-2): MongoNetworkError",
    );
    expect(logged.mock.calls.join("\n")).not.toContain("db.example.test");
  });

  it("still writes the error entry when the log works, and rethrows the call's error", async () => {
    const { taskService, actionLogs } = await createDeps();
    const context = withContext("tenant-default", "corr-refused");

    await expect(
      createCreateTaskTool({ taskService, actionLogs }).execute!({ projectId: "project-missing", title: "Sitemap" }, context),
    ).rejects.toBeInstanceOf(ProjectNotFoundError);
    await expect(
      createAssignTaskTool({ taskService, actionLogs }).execute!({ taskId: "task-missing", assignee: "design" }, context),
    ).rejects.toBeInstanceOf(TaskNotFoundError);

    expect(await actionLogs.listByCorrelationId("tenant-default", "corr-refused")).toEqual([
      expect.objectContaining({
        toolName: "createTask",
        status: "error",
        projectId: "project-missing",
        output: { error: "Project not found for tenant" },
      }),
      expect.objectContaining({
        toolName: "assignTask",
        status: "error",
        taskId: "task-missing",
        output: { error: "Task not found for tenant" },
      }),
    ]);
  });
});
