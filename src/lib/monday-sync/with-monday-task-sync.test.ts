import { describe, expect, it } from "vitest";
import { createInMemoryAgentActionLogRepository } from "@/lib/agent-action-logs/agent-action-log-repository";
import { createInMemoryClientRepository } from "@/lib/clients/client-repository";
import { createClientService } from "@/lib/clients/client-service";
import { createInMemoryBudgetAlertRepository } from "@/lib/projects/budget-alert-repository";
import { createInMemoryProjectRepository } from "@/lib/projects/project-repository";
import { createProjectService } from "@/lib/projects/project-service";
import { createInMemoryTaskRepository } from "@/lib/tasks/task-repository";
import { createTaskService } from "@/lib/tasks/task-service";
import { MondayClientError, type MondayClient } from "./monday-client";
import { syncTaskToMonday } from "./push-task-to-monday";
import { createInMemorySyncLogRepository } from "./sync-log-repository";
import { createNumericMondayClient } from "./testing/numeric-monday-client";
import { withMondayTaskSync } from "./with-monday-task-sync";

const setup = async (monday: MondayClient) => {
  const clients = createClientService(createInMemoryClientRepository());
  const projects = createProjectService(
    createInMemoryProjectRepository(),
    clients,
    createInMemoryBudgetAlertRepository(),
  );
  const taskRepo = createInMemoryTaskRepository();
  const syncLogs = createInMemorySyncLogRepository();
  const base = createTaskService(
    taskRepo,
    projects,
    createInMemoryAgentActionLogRepository(),
  );
  const tasks = withMondayTaskSync(
    base,
    syncTaskToMonday({ tasks: taskRepo, syncLogs, getMonday: () => monday }),
  );

  const client = await clients.create({ tenantId: "tenant-a", name: "Acme" });
  const project = await projects.create({
    tenantId: "tenant-a",
    clientId: client.id,
    name: "Site",
    budget: 1000,
    timelineStart: "2026-09-01",
    timelineEnd: "2026-10-01",
  });

  return { tasks, taskRepo, syncLogs, projectId: project.id };
};

describe("withMondayTaskSync", () => {
  it("pushes create and status/assignee updates to Monday", async () => {
    const monday = createNumericMondayClient();
    const { tasks, projectId } = await setup(monday.client);

    const created = await tasks.create({
      tenantId: "tenant-a",
      projectId,
      title: "Task A",
      assignee: "alice@agency.test",
      correlationId: "c1",
      actorName: "agent-operator",
    });

    expect(created.mondayItemId).toBe("2000000001");
    expect(monday.items.get("2000000001")).toMatchObject({
      status: "not_started",
      assignee: "alice@agency.test",
    });

    const updated = await tasks.update({
      tenantId: "tenant-a",
      taskId: created.id,
      status: "done",
      assignee: "bob@agency.test",
      correlationId: "c2",
      actorName: "agent-operator",
    });

    expect(updated.mondayItemId).toBe("2000000001");
    expect(monday.calls).toEqual([
      { method: "createItem" },
      { method: "updateItem", id: "2000000001" },
    ]);
    expect(monday.items.get("2000000001")).toMatchObject({
      status: "done",
      assignee: "bob@agency.test",
    });
  });

  it("saves the Task when Monday.com fails, and leaves an error in the sync log", async () => {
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
    const { tasks, taskRepo, syncLogs, projectId } = await setup(monday);

    const created = await tasks.create({
      tenantId: "tenant-a",
      projectId,
      title: "Task A",
      assignee: null,
      correlationId: "c1",
      actorName: "agent-operator",
    });
    const updated = await tasks.update({
      tenantId: "tenant-a",
      taskId: created.id,
      status: "in_progress",
      correlationId: "c2",
      actorName: "agent-operator",
    });

    expect(updated).toMatchObject({ status: "in_progress", mondayItemId: null });
    expect(await taskRepo.getByTenantAndId("tenant-a", created.id)).toMatchObject({
      status: "in_progress",
    });
    const logs = await syncLogs.listByTenant("tenant-a");
    expect(logs).toHaveLength(2);
    expect(logs.every((log) => log.outcome === "error" && log.direction === "outbound")).toBe(true);
    expect(logs[0]?.details).toMatchObject({ outcome: "unknown", status: 500 });
  });
});
