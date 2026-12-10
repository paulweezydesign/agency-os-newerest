import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createScriptedFetch,
  type ScriptedStep,
} from "@/lib/integrations/testing/scripted-fetch";
import type { Task } from "@/lib/tasks/schemas";
import { createInMemoryTaskRepository } from "@/lib/tasks/task-repository";
import {
  LinearClientError,
  type LinearClient,
  type LinearIssue,
} from "./linear-client";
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

const MAY_EXIST =
  "The issue may already exist in Linear. If it does, delete it there, because AgencyOS creates another issue on the first save of this Task more than 5 minutes after this attempt.";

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
    const claim = vi.spyOn(tasks, "claimTrackerLink");

    const result = await syncTaskToLinear({ tasks, syncLogs, getLinear: () => null })(task);

    expect(result).toEqual({ status: "skipped", task });
    expect(claim).not.toHaveBeenCalled();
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
      message: `Could not create the Linear issue: Tracker mirror (Linear) request failed (500): Internal server error. ${MAY_EXIST}`,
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
      message: `Could not create the Linear issue: Linear saved issue ENG-123, but its status is of type "canceled", which AgencyOS does not mirror. ${MAY_EXIST}`,
      details: { outcome: "unknown" },
    });
  });

  it("reports an issue it created but could not link", async () => {
    const { tasks, syncLogs, task } = await setup();
    const linear = createUuidLinearClient();
    vi.spyOn(tasks, "completeTrackerLink").mockRejectedValueOnce(new Error("storage down"));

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
      findUserId: async () => null,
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
      message: `Could not create the Linear issue: an unexpected error stopped the sync. ${MAY_EXIST}`,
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

const issueNode = (overrides: Record<string, unknown> = {}) => ({
  id: ISSUE_ID,
  identifier: "ENG-123",
  title: "Draft homepage",
  description: "Scope",
  trashed: null,
  state: { type: "unstarted" },
  assignee: null,
  ...overrides,
});
const issueBody = (field: string, overrides: Record<string, unknown> = {}) => ({
  data: { [field]: { success: true, issue: issueNode(overrides) } },
});
const alice = {
  id: "a1a1a1a1-0000-4000-8000-000000000001",
  name: "Alice Doe",
  displayName: "alice",
  email: "alice@agency.test",
};

describe("syncTaskToLinear assignee results", () => {
  it("logs a conflict naming both assignees when no Linear user matches and the issue keeps its own", async () => {
    const { tasks, syncLogs, task } = await setup({ assignee: "Bob", linearIssueId: ISSUE_ID });
    const { scripted, linear } = scriptedLinear([
      { json: { data: { issue: issueNode({ assignee: alice }) } } },
      { json: { data: { users: { nodes: [] } } } },
      { json: issueBody("issueUpdate", { title: "Draft homepage", assignee: alice }) },
    ]);

    const result = await syncTaskToLinear({ tasks, syncLogs, getLinear: () => linear })(task);

    expect(result).toMatchObject({ status: "synced", linearIssueId: ISSUE_ID });
    expect(scripted.remaining()).toBe(0);
    expect(await syncLogs.listByTenant("tenant-a")).toEqual([
      expect.objectContaining({
        outcome: "conflict",
        message:
          'Updated Linear issue status/assignee from AgencyOS task, but no single Linear user matches the Task assignee "Bob", so the issue\'s assignee is "alice@agency.test"',
        details: expect.objectContaining({ linearAssignee: "alice@agency.test" }),
      }),
    ]);
  });

  it("logs a conflict when a new issue could not be given the Task's assignee, and still links it", async () => {
    const { tasks, syncLogs, task } = await setup({ assignee: "Bob" });
    const { linear } = scriptedLinear([
      { json: statesBody },
      { json: { data: { users: { nodes: [] } } } },
      { json: issueBody("issueCreate") },
    ]);

    const result = await syncTaskToLinear({ tasks, syncLogs, getLinear: () => linear })(task);

    expect(result).toMatchObject({ status: "synced", linearIssueId: ISSUE_ID });
    expect((await tasks.getByTenantAndId("tenant-a", task.id))?.linearIssueId).toBe(ISSUE_ID);
    expect(await syncLogs.listByTenant("tenant-a")).toEqual([
      expect.objectContaining({
        outcome: "conflict",
        message:
          'Created Linear issue from AgencyOS task, but no single Linear user matches the Task assignee "Bob", so the issue\'s assignee is no one',
      }),
    ]);
  });

  it("logs success when the assignee matched", async () => {
    const { tasks, syncLogs, task } = await setup({ assignee: "alice", linearIssueId: ISSUE_ID });
    const { linear } = scriptedLinear([
      { json: { data: { issue: issueNode() } } },
      { json: { data: { users: { nodes: [alice] } } } },
      { json: issueBody("issueUpdate", { assignee: alice }) },
    ]);

    await syncTaskToLinear({ tasks, syncLogs, getLinear: () => linear })(task);

    expect(await syncLogs.listByTenant("tenant-a")).toEqual([
      expect.objectContaining({ outcome: "success" }),
    ]);
  });
});

describe("syncTaskToLinear when the linked issue is gone", () => {
  it("mirrors the Task to a new issue, relinks it and logs the replacement", async () => {
    const linear = createUuidLinearClient();
    const { tasks, syncLogs, task } = await setup({ linearIssueId: ISSUE_ID });

    const result = await syncTaskToLinear({ tasks, syncLogs, getLinear: () => linear.client })(task);

    const [newId] = [...linear.issues.keys()];
    expect(linear.calls).toEqual([
      { method: "updateIssue", id: ISSUE_ID },
      { method: "createIssue" },
    ]);
    expect(result).toMatchObject({ status: "synced", linearIssueId: newId });
    expect((await tasks.getByTenantAndId("tenant-a", task.id))?.linearIssueId).toBe(newId);
    expect(await syncLogs.listByTenant("tenant-a")).toEqual([
      expect.objectContaining({
        outcome: "success",
        linearIssueId: newId,
        message: `Linear issue ${ISSUE_ID} no longer exists, so the Task was mirrored to a new issue and linked to it`,
        details: expect.objectContaining({ replacedLinearIssueId: ISSUE_ID }),
      }),
    ]);
  });

  it("relinks an issue in Linear's trash through the adapter, reading it once and creating once", async () => {
    const NEW_ID = "3a7f4d5b-8c2e-4f60-9b1c-1d2e3f4a5b6c";
    const { tasks, syncLogs, task } = await setup({ linearIssueId: ISSUE_ID });
    const { scripted, linear } = scriptedLinear([
      { json: { data: { issue: issueNode({ trashed: true }) } } },
      { json: statesBody },
      { json: issueBody("issueCreate", { id: NEW_ID, identifier: "ENG-124" }) },
    ]);

    const result = await syncTaskToLinear({ tasks, syncLogs, getLinear: () => linear })(task);

    expect(result).toMatchObject({ status: "synced", linearIssueId: NEW_ID });
    expect(scripted.remaining()).toBe(0);
    expect((await tasks.getByTenantAndId("tenant-a", task.id))?.linearIssueId).toBe(NEW_ID);
  });

  it("keeps the old link and logs an error when the replacement cannot be created", async () => {
    const linear = createUuidLinearClient();
    linear.client.createIssue = async () => {
      throw new LinearClientError("Linear refused issueCreate: Team not found.", { outcome: "not_performed" });
    };
    const { tasks, syncLogs, task } = await setup({ linearIssueId: ISSUE_ID });

    const result = await syncTaskToLinear({ tasks, syncLogs, getLinear: () => linear.client })(task);

    expect(result).toEqual({ status: "failed", task });
    expect((await tasks.getByTenantAndId("tenant-a", task.id))?.linearIssueId).toBe(ISSUE_ID);
    expect(await syncLogs.listByTenant("tenant-a")).toEqual([
      expect.objectContaining({
        outcome: "error",
        linearIssueId: ISSUE_ID,
        message: `Linear issue ${ISSUE_ID} no longer exists, and a new issue could not be created: Linear refused issueCreate: Team not found.`,
      }),
    ]);
  });

  it("warns that the replacement may exist when Linear may have created it", async () => {
    const linear = createUuidLinearClient();
    linear.client.createIssue = async () => {
      throw new LinearClientError("Linear did not answer within 10000ms", { outcome: "unknown" });
    };
    const { tasks, syncLogs, task } = await setup({ linearIssueId: ISSUE_ID });

    const result = await syncTaskToLinear({ tasks, syncLogs, getLinear: () => linear.client })(task);

    expect(result).toEqual({ status: "failed", task });
    expect(await syncLogs.listByTenant("tenant-a")).toEqual([
      expect.objectContaining({
        outcome: "error",
        linearIssueId: ISSUE_ID,
        message: `Linear issue ${ISSUE_ID} no longer exists, and a new issue could not be created: Linear did not answer within 10000ms. ${MAY_EXIST}`,
      }),
    ]);
  });

  it("does not replace an issue for any other failure", async () => {
    const createIssue = vi.fn(async (): Promise<LinearIssue> => {
      throw new Error("not called");
    });
    const linear: LinearClient = {
      findUserId: async () => null,
      createIssue,
      updateIssue: async () => {
        throw new LinearClientError("Linear request failed (503)", { status: 503, outcome: "not_performed" });
      },
    };
    const { tasks, syncLogs, task } = await setup({ linearIssueId: ISSUE_ID });

    const result = await syncTaskToLinear({ tasks, syncLogs, getLinear: () => linear })(task);

    expect(result.status).toBe("failed");
    expect(createIssue).not.toHaveBeenCalled();
  });

  it("creates one replacement when two saves find the issue gone", async () => {
    const linear = createUuidLinearClient();
    const create = linear.client.createIssue;
    let release = () => undefined as void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let started = 0;
    linear.client.createIssue = async (input) => {
      started += 1;
      await gate;
      return create(input);
    };
    const { tasks, syncLogs, task } = await setup({ linearIssueId: ISSUE_ID });
    const sync = syncTaskToLinear({ tasks, syncLogs, getLinear: () => linear.client });

    const results = Promise.all([sync(task), sync(task)]);
    await vi.waitFor(() => expect(started).toBe(1));
    release();

    expect((await results).map((result) => result.status).sort()).toEqual(["superseded", "synced"]);
    expect(linear.issues.size).toBe(1);
  });
});

describe("syncTaskToLinear when saves race", () => {
  it("creates one issue for two saves of an unlinked Task, and sends the later save on", async () => {
    const linear = createUuidLinearClient();
    const create = linear.client.createIssue;
    let release = () => undefined as void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    linear.client.createIssue = async (input) => {
      await gate;
      return create(input);
    };
    const { tasks, syncLogs, task } = await setup();
    const sync = syncTaskToLinear({ tasks, syncLogs, getLinear: () => linear.client });

    const first = sync(task);
    const second = (await tasks.updateByTenantAndId("tenant-a", task.id, { status: "done" }))!;
    const secondResult = await sync(second);
    release();
    const firstResult = await first;

    expect(secondResult).toEqual({ status: "superseded", task: second });
    expect(firstResult.status).toBe("synced");
    const [issue] = [...linear.issues.values()];
    expect(linear.issues.size).toBe(1);
    expect(issue).toMatchObject({ status: "completed" });
    expect((await tasks.getByTenantAndId("tenant-a", task.id))?.linearIssueId).toBe(issue!.id);
  });

  it("gives the claim up when Linear refused the create, so the next save creates the issue", async () => {
    const linear = createUuidLinearClient();
    const create = linear.client.createIssue;
    linear.client.createIssue = async () => {
      throw new LinearClientError("Linear refused issueCreate: Team not found.", { outcome: "not_performed" });
    };
    const { tasks, syncLogs, task } = await setup();
    const sync = syncTaskToLinear({ tasks, syncLogs, getLinear: () => linear.client });
    expect((await sync(task)).status).toBe("failed");
    expect(await syncLogs.listByTenant("tenant-a")).toEqual([
      expect.objectContaining({
        message: "Could not create the Linear issue: Linear refused issueCreate: Team not found.",
      }),
    ]);

    linear.client.createIssue = create;
    const retry = await sync(task);

    expect(retry.status).toBe("synced");
    const [issue] = [...linear.issues.values()];
    expect((await tasks.getByTenantAndId("tenant-a", task.id))?.linearIssueId).toBe(issue!.id);
  });

  it("keeps the claim when Linear may have created the issue, so the next save does not create another", async () => {
    let creates = 0;
    const linear: LinearClient = {
      findUserId: async () => null,
      createIssue: async (): Promise<LinearIssue> => {
        creates += 1;
        throw new LinearClientError("Linear request failed (502)", { status: 502, outcome: "unknown" });
      },
      updateIssue: async () => {
        throw new Error("not called");
      },
    };
    const { tasks, syncLogs, task } = await setup();
    const sync = syncTaskToLinear({ tasks, syncLogs, getLinear: () => linear });

    const first = await sync(task);
    const second = await sync(task);

    expect(first.status).toBe("failed");
    expect(second).toEqual({ status: "superseded", task });
    expect(creates).toBe(1);
    expect(await syncLogs.listByTenant("tenant-a")).toEqual([
      expect.objectContaining({
        outcome: "error",
        message: `Could not create the Linear issue: Linear request failed (502). ${MAY_EXIST}`,
        details: expect.objectContaining({ outcome: "unknown" }),
      }),
    ]);
  });
});
