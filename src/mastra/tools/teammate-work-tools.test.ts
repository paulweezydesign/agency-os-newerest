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
import { createTaskService } from "@/lib/tasks/task-service";
import { createTeammateWorkTools, NotYourTaskError } from "./teammate-work-tools";

const TENANT = "tenant-default";

const setup = async (agentName = "design") => {
  const clientService = createClientService(createInMemoryClientRepository());
  const projectService = createProjectService(
    createInMemoryProjectRepository(),
    clientService,
    createInMemoryBudgetAlertRepository(),
  );
  const actionLogs = createInMemoryAgentActionLogRepository();
  const taskService = createTaskService(createInMemoryTaskRepository(), projectService, actionLogs);
  const client = await clientService.create({ tenantId: TENANT, name: "Ashleys tutus" });
  const timeline = { budget: 5000, timelineStart: "2026-12-01", timelineEnd: "2026-12-31" };
  const shop = await projectService.create({ tenantId: TENANT, clientId: client.id, name: "Shop launch", ...timeline });
  const brand = await projectService.create({ tenantId: TENANT, clientId: client.id, name: "Brand refresh", ...timeline });
  const add = (projectId: string, title: string, assignee: string | null) =>
    taskService.create({ tenantId: TENANT, projectId, title, assignee, correlationId: "seed", actorName: "project-manager" });
  const logo = await add(brand.id, "Design the logo", "design");
  const pages = await add(shop.id, "Design the product pages", "design");
  const api = await add(shop.id, "Build the cart API", "backend");
  const tools = createTeammateWorkTools({
    taskService,
    projectService,
    clientService,
    actionLogs,
    agentName,
  });
  return { tools, taskService, actionLogs, shop, brand, logo, pages, api };
};

const context = (correlationId = "c1") => {
  const requestContext = new RequestContext();
  requestContext.set("tenantId", TENANT);
  requestContext.set("correlationId", correlationId);
  return { requestContext } as never;
};

describe("teammate work tools", () => {
  it("gives a teammate listMyTasks, updateMyTask, findProjects and listTasks", async () => {
    const { tools } = await setup();
    expect(Object.keys(tools).sort()).toEqual(
      ["findProjects", "listMyTasks", "listTasks", "updateMyTask"].sort(),
    );
  });

  it("lists only the teammate's own Tasks, across Projects, with their Project and Client", async () => {
    const { tools, logo, pages, shop } = await setup();
    const result = (await tools.listMyTasks.execute!({}, context())) as {
      tasks: { id: string; projectName: string; clientName: string; projectId: string }[];
    };
    expect(result.tasks.map((task) => task.id).sort()).toEqual([logo.id, pages.id].sort());
    expect(result.tasks.find((task) => task.id === pages.id)).toMatchObject({
      projectId: shop.id,
      projectName: "Shop launch",
      clientName: "Ashleys tutus",
    });
  });

  it("narrows to one Project and leaves done Tasks out unless asked", async () => {
    const { tools, taskService, pages, shop } = await setup();
    const one = (await tools.listMyTasks.execute!({ projectId: shop.id }, context())) as {
      tasks: { id: string }[];
    };
    expect(one.tasks.map((task) => task.id)).toEqual([pages.id]);

    await taskService.update({ tenantId: TENANT, taskId: pages.id, status: "done", correlationId: "c", actorName: "design" });
    const open = (await tools.listMyTasks.execute!({ projectId: shop.id }, context())) as { tasks: unknown[] };
    expect(open.tasks).toEqual([]);
    const all = (await tools.listMyTasks.execute!({ projectId: shop.id, includeDone: true }, context())) as {
      tasks: unknown[];
    };
    expect(all.tasks).toHaveLength(1);
  });

  it("lets a teammate move its own Task and logs it under its name", async () => {
    const { tools, actionLogs, pages } = await setup();
    const result = (await tools.updateMyTask.execute!(
      { taskId: pages.id, status: "in_progress" },
      context("c-move"),
    )) as { task: { status: string } };
    expect(result.task.status).toBe("in_progress");
    const logs = await actionLogs.listByCorrelationId(TENANT, "c-move");
    expect(logs.some((log) => log.toolName === "updateMyTask" && log.agentName === "design" && log.status === "success")).toBe(true);
  });

  it("refuses to move another teammate's Task", async () => {
    const { tools, taskService, api } = await setup();
    await expect(
      tools.updateMyTask.execute!({ taskId: api.id, status: "done" }, context()),
    ).rejects.toThrow(/not assigned to you/);
    expect((await taskService.get(TENANT, api.id))?.status).toBe("todo");
  });

  it("works the same for a spawned teammate", async () => {
    const { tools, taskService, shop } = await setup("spawned:copy-1");
    const task = await taskService.create({
      tenantId: TENANT,
      projectId: shop.id,
      title: "Write the product copy",
      assignee: "spawned:copy-1",
      correlationId: "seed",
      actorName: "project-manager",
    });
    const result = (await tools.listMyTasks.execute!({}, context())) as { tasks: { id: string }[] };
    expect(result.tasks.map((entry) => entry.id)).toEqual([task.id]);
  });
});

describe("teammate work tools when the audit log cannot be written", () => {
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

  it("updateMyTask refuses another teammate's Task with its own error, not the error entry's", async () => {
    const { tools, taskService, actionLogs, api } = await setup();
    const logged = failAppends(actionLogs);

    const failure = await tools.updateMyTask
      .execute!({ taskId: api.id, status: "done" }, context("c-down"))
      .then(() => undefined, (error: unknown) => error);

    expect(failure).toBeInstanceOf(NotYourTaskError);
    expect(failure).toHaveProperty(
      "message",
      "That Task is not assigned to you; ask the Project Manager to reassign it.",
    );
    expect((await taskService.get(TENANT, api.id))?.status).toBe("todo");
    expect(logged.mock.calls).toEqual([
      [
        "[agents] design updateMyTask failed and its error entry was not written (correlation c-down): MongoNetworkError",
      ],
    ]);
  });

  it("still writes updateMyTask's error entry when the log works, and refuses with its own error", async () => {
    const { tools, actionLogs, api } = await setup();
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);

    await expect(
      tools.updateMyTask.execute!({ taskId: api.id, status: "done" }, context("c-refused")),
    ).rejects.toBeInstanceOf(NotYourTaskError);

    expect(await actionLogs.listByCorrelationId(TENANT, "c-refused")).toEqual([
      expect.objectContaining({
        agentName: "design",
        toolName: "updateMyTask",
        status: "error",
        taskId: api.id,
        output: { error: "That Task is not assigned to you; ask the Project Manager to reassign it." },
      }),
    ]);
    expect(logged).not.toHaveBeenCalled();
  });
});
