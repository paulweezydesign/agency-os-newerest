import { beforeEach, describe, expect, it, vi } from "vitest";
import { createInMemoryAgentActionLogRepository } from "@/lib/agent-action-logs/agent-action-log-repository";
import { createInMemoryClientRepository } from "@/lib/clients/client-repository";
import { createClientService } from "@/lib/clients/client-service";
import { notConfiguredError } from "@/lib/integrations/registry";
import type { LinearClient } from "@/lib/linear/linear-client";
import { syncTaskToLinear } from "@/lib/linear/push-task-to-linear";
import { createInMemorySyncLogRepository as createLinearLogs } from "@/lib/linear/sync-log-repository";
import { createUuidLinearClient } from "@/lib/linear/testing/uuid-linear-client";
import { createInMemoryBudgetAlertRepository } from "@/lib/projects/budget-alert-repository";
import { createInMemoryProjectRepository } from "@/lib/projects/project-repository";
import { createProjectService, type ProjectService } from "@/lib/projects/project-service";
import { createInMemoryTaskRepository, type TaskRepository } from "@/lib/tasks/task-repository";
import { MondayClientError, type MondayClient } from "./monday-client";
import { syncTaskToMonday } from "./push-task-to-monday";
import { createInMemorySyncLogRepository as createMondayLogs } from "./sync-log-repository";
import { createNumericMondayClient } from "./testing/numeric-monday-client";

// getTaskService wires the Task service to both trackers; its storage and
// runtimes are replaced here by in-memory ones.
const wiring = vi.hoisted(() => ({
  tasks: null as TaskRepository | null,
  projects: null as ProjectService | null,
  mondaySync: null as unknown,
  linearSync: null as unknown,
}));
vi.mock("@/lib/db/mongodb", () => ({ connectMongo: async () => ({ ready: true }) }));
vi.mock("@/lib/projects/get-project-service", () => ({
  getProjectService: async () => wiring.projects,
}));
vi.mock("@/lib/tasks/mongoose-task-repository", () => ({
  createMongooseTaskRepository: () => wiring.tasks,
}));
vi.mock("@/lib/agent-action-logs/mongoose-agent-action-log-repository", () => ({
  createMongooseAgentActionLogRepository: () => createInMemoryAgentActionLogRepository(),
}));
vi.mock("@/lib/monday-sync/get-monday-runtime", () => ({
  getMondayRuntime: async () => ({ syncTask: wiring.mondaySync }),
}));
vi.mock("@/lib/linear/get-linear-runtime", () => ({
  getLinearRuntime: async () => ({ syncTask: wiring.linearSync }),
}));

import { getTaskService } from "@/lib/tasks/get-task-service";

const disconnected = <T extends object>(id: "monday" | "linear", methods: (keyof T)[]): T =>
  Object.fromEntries(
    methods.map((method) => [
      method,
      async () => {
        throw notConfiguredError(id);
      },
    ]),
  ) as T;

let projectId: string;

const connect = ({ monday, linear }: { monday: MondayClient; linear: LinearClient }) => {
  const tasks = wiring.tasks!;
  const mondayLogs = createMondayLogs();
  const linearLogs = createLinearLogs();
  wiring.mondaySync = syncTaskToMonday({ tasks, syncLogs: mondayLogs, getMonday: () => monday });
  wiring.linearSync = syncTaskToLinear({ tasks, syncLogs: linearLogs, getLinear: () => linear });
  return { mondayLogs, linearLogs };
};

const createTask = async () =>
  (await getTaskService()).create({
    tenantId: "tenant-a",
    projectId,
    title: "Draft homepage",
    assignee: "alice@agency.test",
    correlationId: "c1",
    actorName: "agent-operator",
  });

beforeEach(async () => {
  const clients = createClientService(createInMemoryClientRepository());
  wiring.tasks = createInMemoryTaskRepository();
  wiring.projects = createProjectService(
    createInMemoryProjectRepository(),
    clients,
    createInMemoryBudgetAlertRepository(),
  );
  const client = await clients.create({ tenantId: "tenant-a", name: "Acme" });
  const project = await wiring.projects.create({
    tenantId: "tenant-a",
    clientId: client.id,
    name: "Site",
    budget: 1000,
    timelineStart: "2026-09-01",
    timelineEnd: "2026-10-01",
  });
  projectId = project.id;
});

describe("getTaskService tracker mirrors", () => {
  it("mirrors a saved Task to both trackers when both are connected", async () => {
    const monday = createNumericMondayClient();
    const linear = createUuidLinearClient();
    connect({ monday: monday.client, linear: linear.client });

    const task = await createTask();

    expect(task.mondayItemId).toBe("2000000001");
    expect(task.linearIssueId).toEqual(expect.any(String));
    expect(await wiring.tasks!.getByTenantAndId("tenant-a", task.id)).toMatchObject({
      mondayItemId: "2000000001",
      linearIssueId: task.linearIssueId,
    });
  });

  it("still mirrors to Linear and saves the Task when Monday.com fails", async () => {
    const failure = new MondayClientError("Monday.com answered with 500.", {
      status: 500,
      outcome: "unknown",
    });
    const monday: MondayClient = {
      createItem: async () => {
        throw failure;
      },
      updateItem: async () => {
        throw failure;
      },
    };
    const linear = createUuidLinearClient();
    const { mondayLogs, linearLogs } = connect({ monday, linear: linear.client });

    const task = await createTask();

    expect(task).toMatchObject({ mondayItemId: null, linearIssueId: expect.any(String) });
    expect(await mondayLogs.listByTenant("tenant-a")).toEqual([
      expect.objectContaining({ outcome: "error" }),
    ]);
    expect(await linearLogs.listByTenant("tenant-a")).toEqual([
      expect.objectContaining({ outcome: "success" }),
    ]);
  });

  it("mirrors to Monday.com alone when Linear is not connected", async () => {
    const monday = createNumericMondayClient();
    const { linearLogs } = connect({
      monday: monday.client,
      linear: disconnected<LinearClient>("linear", ["createIssue", "updateIssue"]),
    });

    const task = await createTask();

    expect(task).toMatchObject({ mondayItemId: "2000000001", linearIssueId: null });
    expect(await linearLogs.listByTenant("tenant-a")).toEqual([]);
  });

  it("saves the Task and logs nothing when neither tracker is connected", async () => {
    const { mondayLogs, linearLogs } = connect({
      monday: disconnected<MondayClient>("monday", ["createItem", "updateItem"]),
      linear: disconnected<LinearClient>("linear", ["createIssue", "updateIssue"]),
    });

    const task = await createTask();

    expect(task).toMatchObject({ mondayItemId: null, linearIssueId: null });
    expect(await wiring.tasks!.getByTenantAndId("tenant-a", task.id)).not.toBeNull();
    expect(await mondayLogs.listByTenant("tenant-a")).toEqual([]);
    expect(await linearLogs.listByTenant("tenant-a")).toEqual([]);
  });
});
