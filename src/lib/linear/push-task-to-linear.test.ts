import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createScriptedFetch,
  type ScriptedStep,
} from "@/lib/integrations/testing/scripted-fetch";
import type { Task } from "@/lib/tasks/schemas";
import { createInMemoryTaskRepository } from "@/lib/tasks/task-repository";
import { getLinearClient } from "./get-linear-client";
import type { LinearClient } from "./linear-client";
import { createLinearHttpClient } from "./linear-http-client";
import { syncTaskToLinear } from "./push-task-to-linear";
import { createInMemorySyncLogRepository } from "./sync-log-repository";
import { createUuidLinearClient } from "./testing/uuid-linear-client";

const TEAM_ID = "9cfb482a-81e3-4154-b5b9-2c805e70a02d";
const ISSUE_ID = "2f6e3c4a-7b1d-4e5f-9a8b-0c1d2e3f4a5b";
const config = { LINEAR_API_KEY: "test-token", LINEAR_TEAM_ID: TEAM_ID };

// Team.states and IssuePayload as the Linear adapter reads them (see linear-http-client.test.ts).
const statesBody = {
  data: {
    team: {
      id: TEAM_ID,
      key: "ENG",
      states: {
        nodes: [
          { id: "50000000-0000-4000-8000-000000000002", type: "unstarted", position: 0 },
          { id: "50000000-0000-4000-8000-000000000004", type: "started", position: 0 },
          { id: "50000000-0000-4000-8000-000000000006", type: "completed", position: 0 },
        ],
        pageInfo: { hasNextPage: false },
      },
    },
  },
};
const createdBody = (stateType: string) => ({
  data: {
    issueCreate: {
      success: true,
      issue: {
        id: ISSUE_ID,
        identifier: "ENG-123",
        title: "Draft homepage",
        description: "Scope",
        state: { type: stateType },
        assignee: null,
      },
    },
  },
});

const setup = async (overrides: Partial<Task> = {}) => {
  const tasks = createInMemoryTaskRepository();
  const syncLogs = createInMemorySyncLogRepository();
  const task = await tasks.create({
    tenantId: "tenant-a",
    projectId: "project-1",
    title: "Draft homepage",
    description: "Scope",
    status: "todo",
    assignee: null,
    ...overrides,
  });
  return { tasks, syncLogs, task };
};

const scriptedLinear = (steps: ScriptedStep[]) => {
  const scripted = createScriptedFetch(steps);
  const sleep = vi.fn(async () => undefined);
  return {
    scripted,
    linear: createLinearHttpClient(config, { fetch: scripted.fetch, sleep }),
  };
};

afterEach(() => {
  vi.restoreAllMocks();
});

describe("syncTaskToLinear", () => {
  it("creates a Linear issue, links it on the Task and logs success", async () => {
    const { tasks, syncLogs, task } = await setup({ assignee: "alice@agency.test" });
    const linear = createUuidLinearClient();

    const result = await syncTaskToLinear({ tasks, syncLogs, getLinear: () => linear.client })(task);

    const [issue] = [...linear.issues.values()];
    expect(issue).toMatchObject({
      title: "Draft homepage",
      description: "Scope",
      status: "unstarted",
      assignee: "alice@agency.test",
    });
    expect(result).toEqual({
      status: "synced",
      linearIssueId: issue!.id,
      task: expect.objectContaining({ id: task.id, linearIssueId: issue!.id }),
    });
    expect((await tasks.getByTenantAndId("tenant-a", task.id))?.linearIssueId).toBe(issue!.id);
    expect(await syncLogs.listByTenant("tenant-a")).toEqual([
      expect.objectContaining({
        direction: "outbound",
        outcome: "success",
        taskId: task.id,
        linearIssueId: issue!.id,
      }),
    ]);
  });

  it("updates the linked issue's status and assignee", async () => {
    const linear = createUuidLinearClient();
    const issue = await linear.client.createIssue({
      title: "Draft homepage",
      description: "Scope",
      status: "unstarted",
      assignee: "alice@agency.test",
    });
    const { tasks, syncLogs, task } = await setup({
      status: "in_progress",
      assignee: "bob@agency.test",
      linearIssueId: issue.id,
    });

    const result = await syncTaskToLinear({ tasks, syncLogs, getLinear: () => linear.client })(task);

    expect(result).toEqual({ status: "synced", task, linearIssueId: issue.id });
    expect(linear.issues.get(issue.id)).toMatchObject({
      status: "started",
      assignee: "bob@agency.test",
      title: "Draft homepage",
    });
    expect(linear.calls.at(-1)).toEqual({ method: "updateIssue", id: issue.id });
  });

  it("replaces a link left by the in-memory stand-in with a real issue", async () => {
    const { tasks, syncLogs, task } = await setup({ linearIssueId: "lin-3" });
    const linear = createUuidLinearClient();

    const result = await syncTaskToLinear({ tasks, syncLogs, getLinear: () => linear.client })(task);

    expect(linear.calls).toEqual([{ method: "createIssue" }]);
    expect(result.status).toBe("synced");
    expect(result.task.linearIssueId).not.toBe("lin-3");
    expect(result.task.linearIssueId).toBe([...linear.issues.keys()][0]);
  });

  it("takes a new Linear client for every save", async () => {
    const { tasks, syncLogs, task } = await setup();
    const linear = createUuidLinearClient();
    const getLinear = vi.fn(() => linear.client);
    const sync = syncTaskToLinear({ tasks, syncLogs, getLinear });

    const first = await sync(task);
    await sync(first.task);

    expect(getLinear).toHaveBeenCalledTimes(2);
  });

  it("mirrors nothing and logs nothing when Linear is not connected", async () => {
    const { tasks, syncLogs, task } = await setup();

    const result = await syncTaskToLinear({ tasks, syncLogs, getLinear: getLinearClient })(task);

    expect(result).toEqual({ status: "skipped", task });
    expect(await syncLogs.listByTenant("tenant-a")).toEqual([]);
    expect(await tasks.getByTenantAndId("tenant-a", task.id)).toEqual(task);
  });

  it("records a Linear failure as an error without throwing or retrying", async () => {
    const { tasks, syncLogs, task } = await setup();
    const { scripted, linear } = scriptedLinear([
      { json: statesBody },
      { status: 500, json: { errors: [{ message: "Internal server error" }] } },
    ]);

    const result = await syncTaskToLinear({ tasks, syncLogs, getLinear: () => linear })(task);

    expect(result).toEqual({ status: "failed", task });
    expect(scripted.requests).toHaveLength(2);
    expect(scripted.remaining()).toBe(0);
    const [log] = await syncLogs.listByTenant("tenant-a");
    expect(log).toMatchObject({
      taskId: task.id,
      direction: "outbound",
      outcome: "error",
      message: expect.stringMatching(/^Could not create the Linear issue: Tracker mirror \(Linear\) request failed \(500\)/),
      details: { outcome: "unknown", status: 500 },
    });
    expect(JSON.stringify(log)).not.toContain("test-token");
    expect((await tasks.getByTenantAndId("tenant-a", task.id))?.linearIssueId).toBeNull();
  });

  it("records an issue saved in a state the mirror does not cover as an error, once", async () => {
    const { tasks, syncLogs, task } = await setup();
    const { scripted, linear } = scriptedLinear([
      { json: statesBody },
      { json: createdBody("canceled") },
    ]);

    const result = await syncTaskToLinear({ tasks, syncLogs, getLinear: () => linear })(task);

    expect(result.status).toBe("failed");
    expect(scripted.remaining()).toBe(0);
    const [log] = await syncLogs.listByTenant("tenant-a");
    expect(log).toMatchObject({
      outcome: "error",
      message:
        'Could not create the Linear issue: Linear saved issue ENG-123, but its status is of type "canceled", which AgencyOS does not mirror.',
      details: { outcome: "unknown" },
    });
  });

  it("reports an issue it created but could not link", async () => {
    const { tasks, syncLogs, task } = await setup();
    const linear = createUuidLinearClient();
    vi.spyOn(tasks, "updateByTenantAndId").mockRejectedValueOnce(new Error("storage down"));

    const result = await syncTaskToLinear({ tasks, syncLogs, getLinear: () => linear.client })(task);

    const [issueId] = [...linear.issues.keys()];
    expect(result).toEqual({ status: "failed", task });
    expect(await syncLogs.listByTenant("tenant-a")).toEqual([
      expect.objectContaining({
        outcome: "error",
        linearIssueId: issueId,
        message: `Created Linear issue ${issueId} but could not save its link on the Task, so the next save of this Task creates another issue.`,
      }),
    ]);
  });

  it("names only the error class of an unexpected failure", async () => {
    const { tasks, syncLogs, task } = await setup();
    const linear: LinearClient = {
      createIssue: async () => {
        throw new TypeError("mongodb://user:secret@host/db");
      },
      updateIssue: async () => {
        throw new Error("not called");
      },
    };

    await syncTaskToLinear({ tasks, syncLogs, getLinear: () => linear })(task);

    const [log] = await syncLogs.listByTenant("tenant-a");
    expect(log).toMatchObject({
      outcome: "error",
      message: "Could not create the Linear issue: an unexpected error stopped the sync.",
      details: { error: "TypeError" },
    });
    expect(JSON.stringify(log)).not.toContain("secret");
  });

  it("still answers when the sync log cannot be written", async () => {
    const { tasks, syncLogs, task } = await setup();
    const linear = createUuidLinearClient();
    vi.spyOn(syncLogs, "append").mockRejectedValue(new Error("mongodb://user:secret@host/db"));
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);

    const result = await syncTaskToLinear({ tasks, syncLogs, getLinear: () => linear.client })(task);

    expect(result.status).toBe("synced");
    expect(consoleError).toHaveBeenCalledWith(
      "[linear-sync] could not record the success sync log entry: Error",
    );
  });
});
