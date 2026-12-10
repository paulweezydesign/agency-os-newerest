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
  handed: [] as unknown[],
}));
// Inside a request after() takes a promise or a function; outside one, it throws.
vi.mock("next/server", () => ({
  after: (task: Promise<unknown> | (() => unknown)) => {
    if (!request.active) {
      throw new Error("`after` was called outside a request scope.");
    }
    request.handed.push(task);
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

/** Holds every createItem until `release`, as a slow Monday.com would. */
const slowToCreate = (monday: MondayClient) => {
  let release = () => undefined as void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const client: MondayClient = {
    ...monday,
    createItem: async (input) => {
      await gate;
      return monday.createItem(input);
    },
  };
  return { client, release: () => release() };
};

afterEach(() => {
  request.active = false;
  request.handed = [];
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

  it("starts the mirrors and answers without waiting for a tracker while a request is handled", async () => {
    request.active = true;
    const monday = createNumericMondayClient();
    const slow = slowToCreate(monday.client);
    const { taskRepo, create } = await setup(slow.client);

    const created = await create();

    expect(created).toMatchObject({ mondayItemId: null, linearIssueId: null });
    expect(monday.calls).toEqual([]);
    expect(request.handed).toHaveLength(1);
    expect(typeof request.handed[0]).not.toBe("function");

    slow.release();
    await request.handed[0];

    expect(await taskRepo.getByTenantAndId("tenant-a", created.id)).toMatchObject({
      mondayItemId: "2000000001",
      linearIssueId: expect.any(String),
    });
  });

  it("mirrors a save made while an earlier mirror is still creating, so an older save cannot win", async () => {
    request.active = true;
    const monday = createNumericMondayClient();
    const slow = slowToCreate(monday.client);
    const { tasks, create } = await setup(slow.client);
    const created = await create();
    await tasks.update({
      tenantId: "tenant-a",
      taskId: created.id,
      status: "done",
      correlationId: "c2",
      actorName: "agent-operator",
    });

    slow.release();
    await Promise.all(request.handed);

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
