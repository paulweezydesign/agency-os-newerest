import { afterEach, describe, expect, it, vi } from "vitest";
import { createInMemoryAgentActionLogRepository } from "@/lib/agent-action-logs/agent-action-log-repository";
import { createInMemoryClientRepository } from "@/lib/clients/client-repository";
import { createClientService } from "@/lib/clients/client-service";
import { syncTaskToLinear } from "@/lib/linear/push-task-to-linear";
import { createInMemorySyncLogRepository as createLinearLogs } from "@/lib/linear/sync-log-repository";
import { createUuidLinearClient } from "@/lib/linear/testing/uuid-linear-client";
import { MondayClientError, type MondayClient } from "@/lib/monday-sync/monday-client";
import { syncTaskToMonday } from "@/lib/monday-sync/push-task-to-monday";
import { createInMemorySyncLogRepository as createMondayLogs } from "@/lib/monday-sync/sync-log-repository";
import { createNumericMondayClient } from "@/lib/monday-sync/testing/numeric-monday-client";
import { createInMemoryBudgetAlertRepository } from "@/lib/projects/budget-alert-repository";
import { createInMemoryProjectRepository } from "@/lib/projects/project-repository";
import { createProjectService } from "@/lib/projects/project-service";
import { createInMemoryTaskRepository } from "./task-repository";
import { createTaskService } from "./task-service";

const request = vi.hoisted(() => ({
  active: false,
  scheduled: [] as Array<() => Promise<void>>,
}));
vi.mock("next/server", () => ({
  after: (work: () => Promise<void>) => {
    if (!request.active) {
      throw new Error("`after` was called outside a request scope.");
    }
    request.scheduled.push(work);
  },
}));

import { withTrackerMirrors } from "./with-tracker-mirrors";

const setup = async (monday: MondayClient) => {
  const clients = createClientService(createInMemoryClientRepository());
  const projects = createProjectService(
    createInMemoryProjectRepository(),
    clients,
    createInMemoryBudgetAlertRepository(),
  );
  const taskRepo = createInMemoryTaskRepository();
  const mondayLogs = createMondayLogs();
  const linearLogs = createLinearLogs();
  const linear = createUuidLinearClient();
  const base = createTaskService(taskRepo, projects, createInMemoryAgentActionLogRepository());
  const tasks = withTrackerMirrors(base, [
    syncTaskToMonday({ tasks: taskRepo, syncLogs: mondayLogs, getMonday: () => monday }),
    syncTaskToLinear({ tasks: taskRepo, syncLogs: linearLogs, getLinear: () => linear.client }),
  ]);

  const client = await clients.create({ tenantId: "tenant-a", name: "Acme" });
  const project = await projects.create({
    tenantId: "tenant-a",
    clientId: client.id,
    name: "Site",
    budget: 1000,
    timelineStart: "2026-09-01",
    timelineEnd: "2026-10-01",
  });
  const create = () =>
    tasks.create({
      tenantId: "tenant-a",
      projectId: project.id,
      title: "Task A",
      assignee: "alice@agency.test",
      correlationId: "c1",
      actorName: "agent-operator",
    });

  return { tasks, taskRepo, mondayLogs, linearLogs, linear, create };
};

afterEach(() => {
  request.active = false;
  request.scheduled = [];
});

describe("withTrackerMirrors", () => {
  it("pushes a create and a status/assignee update to both trackers", async () => {
    const monday = createNumericMondayClient();
    const { tasks, taskRepo, linear, create } = await setup(monday.client);

    const created = await create();
    await tasks.update({
      tenantId: "tenant-a",
      taskId: created.id,
      status: "done",
      assignee: "bob@agency.test",
      correlationId: "c2",
      actorName: "agent-operator",
    });

    const stored = await taskRepo.getByTenantAndId("tenant-a", created.id);
    expect(stored?.mondayItemId).toBe("2000000001");
    expect(monday.calls).toEqual([
      { method: "createItem" },
      { method: "updateItem", id: "2000000001" },
    ]);
    expect(monday.items.get("2000000001")).toMatchObject({
      status: "done",
      assignee: "bob@agency.test",
    });
    expect(linear.issues.get(stored!.linearIssueId!)).toMatchObject({
      status: "completed",
      assignee: "bob@agency.test",
    });
  });

  it("answers before any tracker is called while a request is handled, then mirrors after the response", async () => {
    request.active = true;
    const monday = createNumericMondayClient();
    const { taskRepo, linear, create } = await setup(monday.client);

    const created = await create();

    expect(created).toMatchObject({ mondayItemId: null, linearIssueId: null });
    expect(monday.calls).toEqual([]);
    expect(linear.calls).toEqual([]);
    expect(request.scheduled).toHaveLength(1);

    await request.scheduled[0]!();

    expect(await taskRepo.getByTenantAndId("tenant-a", created.id)).toMatchObject({
      mondayItemId: "2000000001",
      linearIssueId: expect.any(String),
    });
  });

  it("mirrors the Task as stored when the mirrors run, so an older save cannot win", async () => {
    request.active = true;
    const monday = createNumericMondayClient();
    const { tasks, create } = await setup(monday.client);
    const created = await create();
    await tasks.update({
      tenantId: "tenant-a",
      taskId: created.id,
      status: "done",
      correlationId: "c2",
      actorName: "agent-operator",
    });

    // The later save's mirror happens to run first.
    await request.scheduled[1]!();
    await request.scheduled[0]!();

    expect(monday.items.get("2000000001")).toMatchObject({ status: "done" });
    expect(monday.calls.filter((call) => call.method === "createItem")).toHaveLength(1);
  });

  it("saves the Task when a tracker fails, and leaves an error in that tracker's sync log", async () => {
    const failure = new MondayClientError("Monday.com answered with 500.", {
      status: 500,
      outcome: "unknown",
    });
    const monday: MondayClient = {
      readItem: async () => {
        throw failure;
      },
      createItem: async () => {
        throw failure;
      },
      updateItem: async () => {
        throw failure;
      },
    };
    const { tasks, taskRepo, mondayLogs, linearLogs, create } = await setup(monday);

    const created = await create();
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
      mondayItemId: null,
      linearIssueId: expect.any(String),
    });
    const logs = await mondayLogs.listByTenant("tenant-a");
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatchObject({
      outcome: "error",
      direction: "outbound",
      details: expect.objectContaining({ outcome: "unknown", status: 500 }),
    });
    expect((await linearLogs.listByTenant("tenant-a")).every((log) => log.outcome === "success")).toBe(true);
  });
});
