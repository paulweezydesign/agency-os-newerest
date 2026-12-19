import { afterEach, describe, expect, it, vi } from "vitest";
import { createInMemoryAgentActionLogRepository } from "@/lib/agent-action-logs/agent-action-log-repository";
import { createInMemoryClientRepository } from "@/lib/clients/client-repository";
import { createClientService } from "@/lib/clients/client-service";
import { applyLinearIssueUpdate } from "@/lib/linear/apply-linear-webhook";
import type { LinearClient } from "@/lib/linear/linear-client";
import { linearIssueUpdateEventSchema } from "@/lib/linear/linear-webhook-schemas";
import type { LinearOutboundIssue } from "@/lib/linear/map-task";
import { syncTaskToLinear } from "@/lib/linear/push-task-to-linear";
import { createInMemorySyncLogRepository as createLinearLogs } from "@/lib/linear/sync-log-repository";
import { issueUpdatePayload, LINEAR_STATES } from "@/lib/linear/testing/linear-webhook-fixtures";
import { createUuidLinearClient } from "@/lib/linear/testing/uuid-linear-client";
import { MondayClientError, type MondayClient } from "@/lib/monday-sync/monday-client";
import { syncTaskToMonday } from "@/lib/monday-sync/push-task-to-monday";
import { createInMemorySyncLogRepository as createMondayLogs } from "@/lib/monday-sync/sync-log-repository";
import { createNumericMondayClient } from "@/lib/monday-sync/testing/numeric-monday-client";
import { createInMemoryBudgetAlertRepository } from "@/lib/projects/budget-alert-repository";
import { createInMemoryProjectRepository } from "@/lib/projects/project-repository";
import { createProjectService } from "@/lib/projects/project-service";
import type { TaskMirror } from "./mirror-task";
import type { Task } from "./schemas";
import { createInMemoryTaskRepository } from "./task-repository";
import { createTaskService, TaskSavedWithoutAuditEntryError } from "./task-service";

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

/**
 * Holds Linear's first issue update until `release`, as the adapter's retried
 * reads can before its write, and lists what each update brought to Linear in
 * the order Linear applied them.
 */
const stallFirstUpdate = (linear: LinearClient) => {
  const update = linear.updateIssue;
  let release = () => undefined as void;
  const stalled = new Promise<void>((resolve) => {
    release = resolve;
  });
  const received: Array<Partial<LinearOutboundIssue>> = [];
  let calls = 0;
  linear.updateIssue = async (id, input) => {
    calls += 1;
    if (calls === 1) await stalled;
    received.push(input);
    return update(id, input);
  };
  return { received, release: () => release() };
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

  it("ends Linear and the Task on the later of two quick saves when the first push stalls", async () => {
    const monday = createNumericMondayClient();
    const { tasks, taskRepo, linear, linearLogs, create } = await setup(monday.client);
    const created = await create();
    const issueId = (await taskRepo.getByTenantAndId("tenant-a", created.id))!.linearIssueId!;
    const stall = stallFirstUpdate(linear.client);
    request.active = true;
    const save = (status: "in_progress" | "done", n: number) =>
      tasks.update({
        tenantId: "tenant-a",
        taskId: created.id,
        status,
        correlationId: `c${n}`,
        actorName: "agent-operator",
      });

    await save("in_progress", 2);
    await save("done", 3);
    await request.handed[1];
    expect(stall.received).toEqual([]);
    stall.release();
    await request.handed[0];

    expect(stall.received.map((input) => input.status)).toEqual(["started", "completed"]);
    expect(linear.issues.get(issueId)).toMatchObject({ status: "completed" });
    // Linear reports both changes, in the order it made them, each at the issue's version after it.
    for (const [from, to, at] of [
      [LINEAR_STATES.todo, LINEAR_STATES.inProgress, "2026-12-10T11:59:58.000Z"],
      [LINEAR_STATES.inProgress, LINEAR_STATES.done, "2026-12-10T11:59:59.000Z"],
    ] as const) {
      await applyLinearIssueUpdate({
        event: linearIssueUpdateEventSchema.parse(
          issueUpdatePayload({
            issueId,
            title: "Task A",
            description: "",
            state: to,
            assignee: null,
            updatedFrom: { stateId: from.id },
            createdAt: at,
          }),
        ),
        task: (await taskRepo.getByTenantAndId("tenant-a", created.id))!,
        tasks: taskRepo,
        syncLogs: linearLogs,
        findUserId: async () => null,
      });
    }
    expect(await taskRepo.getByTenantAndId("tenant-a", created.id)).toMatchObject({ status: "done" });
  });

  it("keeps a later save of the assignee when an earlier push of the status stalls", async () => {
    const monday = createNumericMondayClient();
    const { tasks, taskRepo, linear, create } = await setup(monday.client);
    const created = await create();
    const issueId = (await taskRepo.getByTenantAndId("tenant-a", created.id))!.linearIssueId!;
    const stall = stallFirstUpdate(linear.client);
    request.active = true;

    await tasks.update({
      tenantId: "tenant-a",
      taskId: created.id,
      status: "in_progress",
      correlationId: "c2",
      actorName: "agent-operator",
    });
    await tasks.update({
      tenantId: "tenant-a",
      taskId: created.id,
      assignee: "bob@agency.test",
      correlationId: "c3",
      actorName: "agent-operator",
    });
    await request.handed[1];
    stall.release();
    await request.handed[0];

    // The status did not change after the first push sent it, so the second leaves it out.
    expect(stall.received.map((input) => [input.status, input.assignee])).toEqual([
      ["started", "alice@agency.test"],
      [undefined, "bob@agency.test"],
    ]);
    expect(linear.issues.get(issueId)).toMatchObject({ status: "started", assignee: "bob@agency.test" });
    expect(monday.items.get("2000000001")).toMatchObject({
      status: "working_on_it",
      assignee: "bob@agency.test",
    });
    expect(await taskRepo.getByTenantAndId("tenant-a", created.id)).toMatchObject({
      status: "in_progress",
      assignee: "bob@agency.test",
    });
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

describe("withTrackerMirrors when a save's audit entry cannot be written", () => {
  /**
   * A Task service whose audit log refuses every entry, mirrored by two spies
   * that finish on a later turn, as a tracker's request does. `sent` holds the
   * Tasks each mirror has finished with.
   */
  const setupUnlogged = async () => {
    const clients = createClientService(createInMemoryClientRepository());
    const projects = createProjectService(
      createInMemoryProjectRepository(),
      clients,
      createInMemoryBudgetAlertRepository(),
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
    const taskRepo = createInMemoryTaskRepository();
    const actionLogs = createInMemoryAgentActionLogRepository();
    vi.spyOn(actionLogs, "append").mockRejectedValue(new Error("log store down"));
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const sent: Task[][] = [[], []];
    const mirrors = sent.map((finished) =>
      vi.fn<TaskMirror>(async (task) => {
        await new Promise((resolve) => setTimeout(resolve, 0));
        finished.push(task);
      }),
    );
    const tasks = withTrackerMirrors(createTaskService(taskRepo, projects, actionLogs), mirrors);
    return { tasks, taskRepo, sent, project };
  };

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("sends the status it stored to both trackers, then fails", async () => {
    const { tasks, taskRepo, sent, project } = await setupUnlogged();
    const task = await taskRepo.create({
      tenantId: "tenant-a",
      projectId: project.id,
      title: "Task A",
      description: "",
      status: "todo",
      assignee: null,
    });

    const failure = await tasks
      .update({
        tenantId: "tenant-a",
        taskId: task.id,
        status: "done",
        correlationId: "c2",
        actorName: "agent-operator",
      })
      .then(() => undefined, (error: unknown) => error);

    const stored = await taskRepo.getByTenantAndId("tenant-a", task.id);
    expect(stored).toMatchObject({ status: "done" });
    expect(sent).toEqual([[stored], [stored]]);
    expect(failure).toBeInstanceOf(TaskSavedWithoutAuditEntryError);
    expect(failure).toMatchObject({ task: stored, undone: false });
  });

  it("sends the Task it created to both trackers, then fails", async () => {
    const { tasks, taskRepo, sent, project } = await setupUnlogged();

    const failure = await tasks
      .create({
        tenantId: "tenant-a",
        projectId: project.id,
        title: "Task A",
        correlationId: "c1",
        actorName: "agent-operator",
      })
      .then(() => undefined, (error: unknown) => error);

    const stored = await taskRepo.listByTenantAndProject("tenant-a", project.id);
    expect(stored).toHaveLength(1);
    expect(sent).toEqual([[stored[0]], [stored[0]]]);
    expect(failure).toBeInstanceOf(TaskSavedWithoutAuditEntryError);
    expect(failure).toMatchObject({ task: stored[0], undone: false });
  });

  it("fails without waiting for the trackers while a request is handled, and still sends them the Task", async () => {
    request.active = true;
    const { tasks, taskRepo, sent, project } = await setupUnlogged();
    const task = await taskRepo.create({
      tenantId: "tenant-a",
      projectId: project.id,
      title: "Task A",
      description: "",
      status: "todo",
      assignee: null,
    });

    const failure = await tasks
      .update({
        tenantId: "tenant-a",
        taskId: task.id,
        status: "done",
        correlationId: "c2",
        actorName: "agent-operator",
      })
      .then(() => undefined, (error: unknown) => error);

    expect(failure).toBeInstanceOf(TaskSavedWithoutAuditEntryError);
    expect(sent).toEqual([[], []]);
    expect(request.handed).toHaveLength(1);
    await request.handed[0];
    const stored = await taskRepo.getByTenantAndId("tenant-a", task.id);
    expect(stored).toMatchObject({ status: "done" });
    expect(sent).toEqual([[stored], [stored]]);
  });
});
