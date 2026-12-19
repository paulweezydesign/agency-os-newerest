import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createScriptedFetch,
  type ScriptedStep,
} from "@/lib/integrations/testing/scripted-fetch";
import type { Task } from "@/lib/tasks/schemas";
import {
  createInMemoryTaskRepository,
  TRACKER_LINK_CLAIM_TTL_MS,
  TRACKER_PUSH_STALLED_AFTER_MS,
  type TaskRepository,
} from "@/lib/tasks/task-repository";
import {
  LinearClientError,
  type LinearClient,
  type LinearIssue,
} from "./linear-client";
import { createLinearHttpClient } from "./linear-http-client";
import { mapAgencyTaskToLinear, type LinearOutboundIssue } from "./map-task";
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
    const claim = vi.spyOn(tasks, "claimTrackerPush");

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
        message: `Created Linear issue ${issueId} but could not save its link on the Task. Delete it in Linear, because AgencyOS creates another issue on the first save of this Task more than 5 minutes after this attempt.`,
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

/**
 * A Linear double whose first call of `method` waits until `release`, and
 * then fails with `firstError` when one is given. `started` counts the calls
 * of `method`; `received` lists, in the order Linear applied them, the
 * inputs of those that went through.
 */
const holdFirst = (
  linear: ReturnType<typeof createUuidLinearClient>,
  method: "createIssue" | "updateIssue",
  firstError?: Error,
) => {
  let release = () => undefined as void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const received: Array<Partial<LinearOutboundIssue>> = [];
  let calls = 0;
  const pass = async (call: () => Promise<LinearIssue>, input: Partial<LinearOutboundIssue>) => {
    calls += 1;
    if (calls === 1) {
      await gate;
      if (firstError) throw firstError;
    }
    const issue = await call();
    received.push(input);
    return issue;
  };
  if (method === "createIssue") {
    const create = linear.client.createIssue;
    linear.client.createIssue = (input) => pass(() => create(input), input);
  } else {
    const update = linear.client.updateIssue;
    linear.client.updateIssue = (id, input) => pass(() => update(id, input), input);
  }
  return { received, release: () => release(), started: () => calls };
};

/** A Task linked to an issue the Linear double holds, as AgencyOS last pushed it. */
const linkedSetup = async () => {
  const linear = createUuidLinearClient();
  const issue = await linear.client.createIssue({
    title: "Draft homepage",
    description: "Scope",
    status: "unstarted",
    assignee: null,
  });
  linear.calls.length = 0;
  const { tasks, syncLogs, task } = await setup({ linearIssueId: issue.id });
  const sync = syncTaskToLinear({ tasks, syncLogs, getLinear: () => linear.client });
  const save = async (patch: Parameters<typeof tasks.updateByTenantAndId>[2]) =>
    (await tasks.updateByTenantAndId("tenant-a", task.id, patch))!;
  const logs = () => syncLogs.listByTenant("tenant-a");
  return { linear, tasks, syncLogs, task, issueId: issue.id, sync, save, logs };
};

describe("syncTaskToLinear sends one push at a time", () => {
  it("makes a save during a push give way, then sends it after, so Linear ends on the later save", async () => {
    const { linear, issueId, sync, save, logs } = await linkedSetup();
    const held = holdFirst(linear, "updateIssue");

    const first = sync(await save({ status: "in_progress" }));
    await vi.waitFor(() => expect(held.started()).toBe(1));
    const later = await save({ status: "done" });
    const second = await sync(later);

    expect(second).toEqual({ status: "superseded", task: later });
    expect(held.started()).toBe(1);
    held.release();
    expect(await first).toEqual({ status: "synced", task: later, linearIssueId: issueId });
    expect(held.received.map((input) => input.status)).toEqual(["started", "completed"]);
    expect(linear.issues.get(issueId)).toMatchObject({ status: "completed" });
    expect((await logs()).map((log) => log.outcome)).toEqual(["success", "success"]);
  });

  it("does not let an older push undo a later save of the assignee", async () => {
    const { linear, issueId, sync, save } = await linkedSetup();
    const held = holdFirst(linear, "updateIssue");

    const first = sync(await save({ status: "in_progress" }));
    await vi.waitFor(() => expect(held.started()).toBe(1));
    expect((await sync(await save({ assignee: "bob@agency.test" }))).status).toBe("superseded");
    held.release();
    await first;

    // The status did not change after the first push sent it, so the second leaves it out.
    expect(held.received.map((input) => [input.status, input.assignee])).toEqual([
      ["started", null],
      [undefined, "bob@agency.test"],
    ]);
    expect(linear.issues.get(issueId)).toMatchObject({ status: "started", assignee: "bob@agency.test" });
  });

  it("sends the Task as stored, even when called with an older copy", async () => {
    const { linear, task, issueId, sync, save } = await linkedSetup();
    const held = holdFirst(linear, "updateIssue");

    const first = sync(task);
    await vi.waitFor(() => expect(held.started()).toBe(1));
    await save({ status: "done" });
    expect((await sync(task)).status).toBe("superseded");
    held.release();
    const result = await first;

    expect(result.task).toMatchObject({ status: "done" });
    expect(held.received.map((input) => input.status)).toEqual(["unstarted", "completed"]);
    expect(linear.issues.get(issueId)).toMatchObject({ status: "completed" });
  });

  it("updates the linked issue, not a new one, when called with a copy from before the link", async () => {
    const linear = createUuidLinearClient();
    const { tasks, syncLogs, task } = await setup();
    const sync = syncTaskToLinear({ tasks, syncLogs, getLinear: () => linear.client });
    expect((await sync(task)).status).toBe("synced");
    const later = (await tasks.updateByTenantAndId("tenant-a", task.id, { status: "done" }))!;

    const result = await sync(task);

    const [issueId] = [...linear.issues.keys()];
    expect(linear.calls).toEqual([{ method: "createIssue" }, { method: "updateIssue", id: issueId }]);
    expect(linear.issues.get(issueId!)).toMatchObject({ status: "completed" });
    expect(result).toEqual({ status: "synced", task: later, linearIssueId: issueId });
  });

  it("never throws when the claim cannot be dropped, and leaves it to expire", async () => {
    const { linear, tasks, issueId, sync, save, logs } = await linkedSetup();
    vi.spyOn(tasks, "finishTrackerPush").mockRejectedValueOnce(new Error("mongodb://user:secret@db"));
    const saved = await save({ status: "done" });

    expect(await sync(saved)).toEqual({ status: "synced", task: saved, linearIssueId: issueId });
    expect(await sync(saved)).toEqual({ status: "superseded", task: saved });
    expect(linear.calls).toHaveLength(1);
    expect((await logs()).map((log) => log.outcome)).toEqual(["success"]);
  });

  it("still sends a save that gave way when the push it gave way to fails, and logs the failure", async () => {
    const { linear, issueId, sync, save, logs } = await linkedSetup();
    const held = holdFirst(
      linear,
      "updateIssue",
      new LinearClientError("Linear request failed (503)", { status: 503, outcome: "not_performed" }),
    );

    const first = sync(await save({ status: "in_progress" }));
    await vi.waitFor(() => expect(held.started()).toBe(1));
    expect((await sync(await save({ status: "done" }))).status).toBe("superseded");
    held.release();

    expect(await first).toMatchObject({ status: "synced", linearIssueId: issueId });
    expect(held.received.map((input) => input.status)).toEqual(["completed"]);
    expect(linear.issues.get(issueId)).toMatchObject({ status: "completed" });
    expect(await logs()).toEqual([
      expect.objectContaining({ outcome: "success", linearIssueId: issueId }),
      expect.objectContaining({
        outcome: "error",
        linearIssueId: issueId,
        message: "Could not update the Linear issue: Linear request failed (503)",
      }),
    ]);
  });

  it("sends a save that gave way even when it matches what the push sent, since the issue may have changed in Linear since", async () => {
    const { linear, tasks, task, issueId, sync, save, logs } = await linkedSetup();
    const update = linear.client.updateIssue;
    let answer = () => undefined as void;
    const answered = new Promise<void>((resolve) => {
      answer = resolve;
    });
    const received: Array<string | undefined> = [];
    linear.client.updateIssue = async (id, input) => {
      const issue = await update(id, input);
      received.push(input.status);
      if (received.length === 1) await answered;
      return issue;
    };

    const first = sync(await save({ status: "done" }));
    await vi.waitFor(() => expect(received).toHaveLength(1));
    // Linear holds the push but has not answered. Someone moves the issue
    // back in Linear, and Linear's webhook writes that to the Task.
    linear.issues.set(issueId, { ...linear.issues.get(issueId)!, status: "started" });
    await tasks.updateByTenantAndId("tenant-a", task.id, { status: "in_progress" });
    // A user saves "done" again: what the push sent, so it gives way.
    expect((await sync(await save({ status: "done" }))).status).toBe("superseded");
    answer();

    expect(await first).toMatchObject({ status: "synced", linearIssueId: issueId });
    expect(received).toEqual(["completed", "completed"]);
    expect(linear.issues.get(issueId)).toMatchObject({ status: "completed" });
    expect((await logs()).map((log) => log.outcome)).toEqual(["success", "success"]);
  });

  it("recreates a deleted issue exactly once while a save waits, then sends that save", async () => {
    const linear = createUuidLinearClient();
    const held = holdFirst(linear, "createIssue");
    const { tasks, syncLogs, task } = await setup({ linearIssueId: ISSUE_ID });
    const sync = syncTaskToLinear({ tasks, syncLogs, getLinear: () => linear.client });

    const first = sync(task);
    await vi.waitFor(() => expect(held.started()).toBe(1));
    const later = (await tasks.updateByTenantAndId("tenant-a", task.id, { status: "done" }))!;
    expect((await sync(later)).status).toBe("superseded");
    held.release();
    const result = await first;

    const [newId] = [...linear.issues.keys()];
    expect(linear.calls).toEqual([
      { method: "updateIssue", id: ISSUE_ID },
      { method: "createIssue" },
      { method: "updateIssue", id: newId },
    ]);
    expect(result).toMatchObject({ status: "synced", linearIssueId: newId });
    expect(linear.issues.get(newId!)).toMatchObject({ status: "completed" });
  });

  it("tries the create again for a save that gave way when Linear refused the first", async () => {
    const linear = createUuidLinearClient();
    const held = holdFirst(
      linear,
      "createIssue",
      new LinearClientError("Linear refused issueCreate: Team not found.", { outcome: "not_performed" }),
    );
    const { tasks, syncLogs, task } = await setup();
    const sync = syncTaskToLinear({ tasks, syncLogs, getLinear: () => linear.client });

    const first = sync(task);
    await vi.waitFor(() => expect(held.started()).toBe(1));
    const later = (await tasks.updateByTenantAndId("tenant-a", task.id, { status: "done" }))!;
    expect((await sync(later)).status).toBe("superseded");
    held.release();
    const result = await first;

    const [issue] = [...linear.issues.values()];
    expect(held.started()).toBe(2);
    expect(linear.issues.size).toBe(1);
    expect(issue).toMatchObject({ status: "completed" });
    expect(result).toMatchObject({ status: "synced", linearIssueId: issue!.id });
    expect((await syncLogs.listByTenant("tenant-a")).map((log) => log.outcome)).toEqual(["success", "error"]);
  });

  it("keeps the claim after a create with an unknown outcome, even with a save waiting", async () => {
    const linear = createUuidLinearClient();
    const held = holdFirst(
      linear,
      "createIssue",
      new LinearClientError("Linear request failed (502)", { status: 502, outcome: "unknown" }),
    );
    const { tasks, syncLogs, task } = await setup();
    const sync = syncTaskToLinear({ tasks, syncLogs, getLinear: () => linear.client });

    const first = sync(task);
    await vi.waitFor(() => expect(held.started()).toBe(1));
    expect((await sync(task)).status).toBe("superseded");
    held.release();

    expect((await first).status).toBe("failed");
    expect(await sync(task)).toEqual({ status: "superseded", task });
    expect(held.started()).toBe(1);
    expect(linear.issues.size).toBe(0);
  });

  it("logs that a change waits on a push that may have stopped only once its claim is over three minutes old", async () => {
    const { linear, tasks, task, issueId, sync, logs } = await linkedSetup();
    const young = new Date(Date.now() - 1_000);
    await tasks.claimTrackerPush("tenant-a", task.id, "linearIssueId", { token: "stopped", now: young });

    expect(await sync(task)).toEqual({ status: "superseded", task });
    expect(await logs()).toEqual([]);

    await tasks.finishTrackerPush("tenant-a", task.id, "linearIssueId", "stopped");
    const old = new Date(Date.now() - TRACKER_PUSH_STALLED_AFTER_MS - 1_000);
    await tasks.claimTrackerPush("tenant-a", task.id, "linearIssueId", { token: "stopped", now: old });

    expect(await sync(task)).toEqual({ status: "superseded", task });
    expect(linear.calls).toEqual([]);
    const expires = new Date(old.getTime() + TRACKER_LINK_CLAIM_TTL_MS);
    expect(await logs()).toEqual([
      expect.objectContaining({
        direction: "outbound",
        outcome: "error",
        linearIssueId: issueId,
        message: `This change is waiting on a push of this Task to Linear that started at ${old.toISOString()} and may have stopped. The first save of this Task after ${expires.toISOString()} sends it.`,
      }),
    ]);
  });

  it.each<[string, LinearClientError | undefined, string[]]>([
    ["succeeds", undefined, ["started", "completed"]],
    [
      "may have reached Linear",
      new LinearClientError("Linear request failed (502)", { status: 502, outcome: "unknown" }),
      ["completed"],
    ],
  ])("reads the Task for a save that gave way, when the push it gave way to %s, before Linear's report of that push can set it back", async (_first, firstError, sent) => {
    const { linear, syncLogs, issueId, sync, save } = await linkedSetup();
    const held = holdFirst(linear, "updateIssue", firstError);
    const append = syncLogs.append;
    let posted = () => undefined as void;
    const posting = new Promise<void>((resolve) => {
      posted = resolve;
    });
    // The first entry takes as long as a Slack post of a conflict or an error.
    const slowAppend = vi.spyOn(syncLogs, "append").mockImplementationOnce(async (entry) => {
      const log = await append(entry);
      await posting;
      return log;
    });

    const first = sync(await save({ status: "in_progress" }));
    await vi.waitFor(() => expect(held.started()).toBe(1));
    expect((await sync(await save({ status: "done" }))).status).toBe("superseded");
    held.release();
    await vi.waitFor(() => expect(slowAppend).toHaveBeenCalled());
    // Linear reports the first push, and the inbound webhook writes it to the Task.
    await save({ status: "in_progress" });
    posted();
    await first;

    expect(held.received.map((input) => input.status)).toEqual(sent);
    expect(linear.issues.get(issueId)).toMatchObject({ status: "completed" });
  });

  it("does not push back a change Linear's webhook wrote to the Task during a push", async () => {
    const { linear, issueId, sync, save, tasks, task } = await linkedSetup();
    const held = holdFirst(linear, "updateIssue");

    const sent = await save({ status: "in_progress" });
    const first = sync(sent);
    await vi.waitFor(() => expect(held.started()).toBe(1));
    // The inbound webhook writes through the repository and sets no mark.
    await tasks.updateByTenantAndId("tenant-a", task.id, { assignee: "carol@agency.test" });
    held.release();

    expect(await first).toEqual({ status: "synced", task: sent, linearIssueId: issueId });
    expect(linear.calls).toHaveLength(1);
  });

  it("takes the claim when the push holding it finishes before it can be marked", async () => {
    const { linear, tasks, task, sync } = await linkedSetup();
    await tasks.claimTrackerPush("tenant-a", task.id, "linearIssueId", { token: "other", now: new Date() });
    vi.spyOn(tasks, "markTrackerPushPending").mockImplementationOnce(async () => {
      await tasks.finishTrackerPush("tenant-a", task.id, "linearIssueId", "other");
      return null;
    });

    expect((await sync(task)).status).toBe("synced");
    expect(linear.calls).toHaveLength(1);
  });

  it("gives way without a mark to a push that took the claim after this change was saved", async () => {
    const { linear, tasks, task, sync, logs } = await linkedSetup();
    await tasks.claimTrackerPush("tenant-a", task.id, "linearIssueId", { token: "other", now: new Date() });
    vi.spyOn(tasks, "markTrackerPushPending").mockImplementationOnce(async () => {
      await tasks.finishTrackerPush("tenant-a", task.id, "linearIssueId", "other");
      await tasks.claimTrackerPush("tenant-a", task.id, "linearIssueId", { token: "newer", now: new Date() });
      return null;
    });

    expect(await sync(task)).toEqual({ status: "superseded", task });
    expect(linear.calls).toEqual([]);
    expect(await logs()).toEqual([]);
  });

  it("logs an error and updates nothing when the claim cannot be written", async () => {
    const { linear, tasks, task, issueId, sync, logs } = await linkedSetup();
    vi.spyOn(tasks, "claimTrackerPush").mockRejectedValueOnce(new Error("mongodb://user:secret@db"));

    expect(await sync(task)).toEqual({ status: "failed", task });
    expect(linear.calls).toEqual([]);
    const [log] = await logs();
    expect(log).toMatchObject({
      outcome: "error",
      linearIssueId: issueId,
      message: "Could not reserve the Task to update its Linear issue, so the issue was not updated.",
      details: expect.objectContaining({ error: "Error" }),
    });
    expect(JSON.stringify(log)).not.toContain("secret");
  });
});

const BOB_ID = "b2b2b2b2-0000-4000-8000-000000000002";

const operationOf = (request: { json: unknown }): string | undefined =>
  /^(?:query|mutation) (\w+)/.exec((request.json as { query?: string } | undefined)?.query ?? "")?.[1];

/**
 * A Task linked to an issue the Linear double holds and stamps with versions;
 * Alice is found as "jdoe", Bob by his email.
 */
const matchingSetup = async (assignee: string | null) => {
  const linear = createUuidLinearClient(
    {
      [alice.id]: ["jdoe", alice.email],
      [BOB_ID]: ["bob@agency.test"],
    },
    { versionAt: versions() },
  );
  const issue = await linear.client.createIssue({
    title: "Draft homepage",
    description: "Scope",
    status: "unstarted",
    assignee: null,
  });
  linear.calls.length = 0;
  const { tasks, syncLogs, task } = await setup({ assignee, linearIssueId: issue.id });
  const sync = syncTaskToLinear({ tasks, syncLogs, getLinear: () => linear.client });
  const save = async (patch: Parameters<typeof tasks.updateByTenantAndId>[2]) =>
    (await tasks.updateByTenantAndId("tenant-a", task.id, patch))!;
  const saved = () => tasks.getLinearAssigneeMatch("tenant-a", task.id);
  const logs = () => syncLogs.listByTenant("tenant-a");
  return { linear, tasks, task, issueId: issue.id, sync, save, saved, logs };
};

describe("syncTaskToLinear saves which Linear user the assignee matched", () => {
  it("saves it with the link of a new issue, under the assignee as pushed, from the adapter's own lookup", async () => {
    const { tasks, syncLogs, task } = await setup({ assignee: "ALICE" });
    const { scripted, linear } = scriptedLinear([
      { json: statesBody },
      { json: { data: { users: { nodes: [alice] } } } },
      { json: issueBody("issueCreate", { assignee: alice }) },
    ]);

    const result = await syncTaskToLinear({ tasks, syncLogs, getLinear: () => linear })(task);

    expect(result).toMatchObject({ status: "synced", linearIssueId: ISSUE_ID });
    expect(await tasks.getLinearAssigneeMatch("tenant-a", task.id)).toEqual({ name: "ALICE", userId: alice.id });
    expect(scripted.requests.map(operationOf)).toEqual(["TeamWorkflowStates", "UsersByName", "IssueCreate"]);
    expect(scripted.remaining()).toBe(0);
    expect((await syncLogs.listByTenant("tenant-a")).map((log) => log.outcome)).toEqual(["success"]);
  });

  it("saves it with the finish of an update, from the adapter's own lookup", async () => {
    const { tasks, syncLogs, task } = await setup({ assignee: "alice", linearIssueId: ISSUE_ID });
    const { scripted, linear } = scriptedLinear([
      { json: { data: { issue: issueNode() } } },
      { json: { data: { users: { nodes: [alice] } } } },
      { json: issueBody("issueUpdate", { assignee: alice }) },
    ]);

    const result = await syncTaskToLinear({ tasks, syncLogs, getLinear: () => linear })(task);

    expect(result).toEqual({ status: "synced", task, linearIssueId: ISSUE_ID });
    expect(await tasks.getLinearAssigneeMatch("tenant-a", task.id)).toEqual({ name: "alice", userId: alice.id });
    expect(scripted.requests.map(operationOf)).toEqual(["Issue", "UsersByName", "IssueUpdate"]);
    expect(scripted.remaining()).toBe(0);
  });

  it("saves a null user for a name no single Linear user matches, and logs the conflict as before", async () => {
    const { tasks, syncLogs, task } = await setup({ assignee: "Bob", linearIssueId: ISSUE_ID });
    const { linear } = scriptedLinear([
      { json: { data: { issue: issueNode({ assignee: alice }) } } },
      { json: { data: { users: { nodes: [] } } } },
      { json: issueBody("issueUpdate", { assignee: alice }) },
    ]);

    await syncTaskToLinear({ tasks, syncLogs, getLinear: () => linear })(task);

    expect(await tasks.getLinearAssigneeMatch("tenant-a", task.id)).toEqual({ name: "Bob", userId: null });
    expect((await syncLogs.listByTenant("tenant-a")).map((log) => log.outcome)).toEqual(["conflict"]);
  });

  it("replaces it on the next push, and saves no one when the Task has no assignee", async () => {
    const { sync, save, saved, linear } = await matchingSetup("jdoe");

    await sync(await save({ status: "in_progress" }));
    const first = await saved();
    await sync(await save({ assignee: "bob@agency.test" }));
    const second = await saved();
    await sync(await save({ assignee: null }));

    expect(first).toEqual({ name: "jdoe", userId: alice.id });
    expect(second).toEqual({ name: "bob@agency.test", userId: BOB_ID });
    expect(await saved()).toEqual({ name: null, userId: null });
    expect(linear.calls.map((call) => call.method)).toEqual(["updateIssue", "updateIssue", "updateIssue"]);
  });

  it("forgets it when the Linear client does not say whom the name matched", async () => {
    const { linear, tasks, sync, save, saved } = await matchingSetup("jdoe");
    await sync(await save({ status: "in_progress" }));
    const update = linear.client.updateIssue;
    const silent: LinearClient = {
      ...linear.client,
      updateIssue: async (id, input) => {
        const { matchedAssigneeId: _matched, ...issue } = await update(id, input);
        return issue;
      },
    };

    await syncTaskToLinear({ tasks, syncLogs: createInMemorySyncLogRepository(), getLinear: () => silent })(
      await save({ assignee: "bob@agency.test" }),
    );

    expect(await saved()).toBeNull();
  });

  it.each([
    ["refused an update that sent the assignee", "not_performed" as const, { assignee: "bob@agency.test" }, true],
    ["may have carried out an update that left the assignee out", "unknown" as const, { status: "done" as const }, true],
    ["may have carried out an update that sent the assignee", "unknown" as const, { assignee: "bob@agency.test" }, false],
  ])("when Linear %s, keeps the saved match only while Linear surely still holds it", async (_label, outcome, patch, kept) => {
    const { linear, sync, save, saved, logs } = await matchingSetup("jdoe");
    await sync(await save({ status: "in_progress" }));
    linear.client.updateIssue = async () => {
      throw new LinearClientError("Linear request failed (503)", { status: 503, outcome });
    };

    const result = await sync(await save(patch));

    expect(result.status).toBe("failed");
    expect(await saved()).toEqual(kept ? { name: "jdoe", userId: alice.id } : null);
    expect((await logs()).map((log) => log.outcome)).toEqual(["error", "success"]);
  });

  it.each([
    ["refused", "not_performed" as const],
    ["may have been carried out", "unknown" as const],
  ])("saves nothing when the create was %s", async (_label, outcome) => {
    const { tasks, syncLogs, task } = await setup({ assignee: "jdoe" });
    const linear = createUuidLinearClient({ [alice.id]: ["jdoe"] });
    linear.client.createIssue = async () => {
      throw new LinearClientError("Linear request failed (502)", { status: 502, outcome });
    };

    const result = await syncTaskToLinear({ tasks, syncLogs, getLinear: () => linear.client })(task);

    expect(result.status).toBe("failed");
    expect(await tasks.getLinearAssigneeMatch("tenant-a", task.id)).toBeNull();
  });

  it("leaves the push synced and logs nothing more when the write that saves it fails", async () => {
    const { tasks, issueId, sync, save, saved, logs } = await matchingSetup("jdoe");
    vi.spyOn(tasks, "finishTrackerPush").mockRejectedValueOnce(new Error("mongodb://user:secret@db"));
    const sent = await save({ status: "done" });

    expect(await sync(sent)).toEqual({ status: "synced", task: sent, linearIssueId: issueId });
    expect(await saved()).toBeNull();
    expect((await logs()).map((log) => log.outcome)).toEqual(["success"]);
  });

  it("ends on the match of the push that sent the later save, not of the push it gave way to", async () => {
    const { linear, issueId, sync, save, saved } = await matchingSetup(null);
    const held = holdFirst(linear, "updateIssue");

    const first = sync(await save({ assignee: "jdoe" }));
    await vi.waitFor(() => expect(held.started()).toBe(1));
    expect((await sync(await save({ assignee: "bob@agency.test" }))).status).toBe("superseded");
    held.release();
    await first;

    expect(held.received.map((input) => input.assignee)).toEqual(["jdoe", "bob@agency.test"]);
    expect(linear.issues.get(issueId)).toMatchObject({ assignee: "bob@agency.test" });
    expect(await saved()).toEqual({ name: "bob@agency.test", userId: BOB_ID });
  });

  it("saves nothing for a push whose claim another push took over", async () => {
    const { linear, tasks, task, sync, save, saved } = await matchingSetup(null);
    const held = holdFirst(linear, "updateIssue");

    const first = sync(await save({ assignee: "jdoe" }));
    await vi.waitFor(() => expect(held.started()).toBe(1));
    await tasks.claimTrackerPush("tenant-a", task.id, "linearIssueId", {
      token: "newer",
      now: new Date(Date.now() + TRACKER_LINK_CLAIM_TTL_MS),
    });
    held.release();

    expect((await first).status).toBe("synced");
    expect(await saved()).toBeNull();
  });
});

/**
 * A linked Task whose status Linear took from AgencyOS in a first push.
 * `inputs` lists what each later update sent.
 */
const pushedSetup = async () => {
  const context = await linkedSetup();
  expect((await context.sync(context.task)).status).toBe("synced");
  context.linear.calls.length = 0;
  const inputs: Array<Partial<LinearOutboundIssue>> = [];
  const update = context.linear.client.updateIssue;
  context.linear.client.updateIssue = (id, input) => {
    inputs.push(input);
    return update(id, input);
  };
  return { ...context, inputs };
};

/** As pushedSetup, with the issue then moved in Linear to a state AgencyOS has no equivalent for (null in the double), such as canceled. */
const canceledSetup = async () => {
  const context = await pushedSetup();
  context.linear.issues.set(context.issueId, { ...context.linear.issues.get(context.issueId)!, status: null });
  return context;
};

describe("syncTaskToLinear keeps a state AgencyOS has no equivalent for", () => {
  it("leaves a canceled issue canceled for an assignee-only save, sends the rest and logs success", async () => {
    const { linear, issueId, sync, save, logs, inputs } = await canceledSetup();

    const saved = await save({ assignee: "bob@agency.test", title: "Ship homepage" });
    const result = await sync(saved);

    expect(result).toEqual({ status: "synced", task: saved, linearIssueId: issueId });
    expect(inputs).toEqual([{ title: "Ship homepage", description: "Scope", assignee: "bob@agency.test" }]);
    expect(linear.issues.get(issueId)).toMatchObject({ status: null, title: "Ship homepage", assignee: "bob@agency.test" });
    const [latest] = await logs();
    expect(latest).toMatchObject({
      outcome: "success",
      linearIssueId: issueId,
      message: "Updated Linear issue status/assignee from AgencyOS task",
      details: { mapped: mapAgencyTaskToLinear(saved), statusSent: false },
    });
  });

  it("sends a status changed in AgencyOS, which replaces the canceled state", async () => {
    const { linear, issueId, sync, save, logs, inputs } = await canceledSetup();

    await sync(await save({ status: "done" }));

    expect(inputs.map((input) => input.status)).toEqual(["completed"]);
    expect(linear.issues.get(issueId)).toMatchObject({ status: "completed" });
    expect((await logs())[0]?.details).not.toHaveProperty("statusSent");
  });

  it("sends the status again after it changed and changed back, even though it matches what was last sent", async () => {
    const { linear, tasks, task, issueId, sync, save, inputs } = await pushedSetup();
    // Someone moves the issue on in Linear, and Linear's webhook writes it to the Task.
    linear.issues.set(issueId, { ...linear.issues.get(issueId)!, status: "started" });
    await tasks.updateByTenantAndId("tenant-a", task.id, { status: "in_progress" });

    // A user moves the Task back to the status AgencyOS last sent.
    await sync(await save({ status: "todo" }));

    expect(inputs.map((input) => input.status)).toEqual(["unstarted"]);
    expect(linear.issues.get(issueId)).toMatchObject({ status: "unstarted" });
  });

  it.each([
    ["refused", "not_performed" as const],
    ["may have been carried out", "unknown" as const],
  ])("sends a status again on the next save when the push that sent it was %s", async (_label, outcome) => {
    const { linear, issueId, sync, save, inputs } = await canceledSetup();
    const update = linear.client.updateIssue;
    linear.client.updateIssue = async (id, input) => {
      linear.client.updateIssue = update;
      inputs.push(input);
      throw new LinearClientError("Linear request failed (503)", { status: 503, outcome });
    };

    expect((await sync(await save({ status: "done" }))).status).toBe("failed");
    expect((await sync(await save({ assignee: "bob@agency.test" }))).status).toBe("synced");

    expect(inputs.map((input) => input.status)).toEqual(["completed", "completed"]);
    expect(linear.issues.get(issueId)).toMatchObject({ status: "completed", assignee: "bob@agency.test" });
  });

  it("keeps the status revision only with the finish of a push Linear carried out that sent the status", async () => {
    const { linear, tasks, sync, save } = await canceledSetup();
    const finish = vi.spyOn(tasks, "finishTrackerPush");
    const update = linear.client.updateIssue;
    linear.client.updateIssue = async () => {
      linear.client.updateIssue = update;
      throw new LinearClientError("Linear request failed (503)", { status: 503, outcome: "unknown" });
    };

    await sync(await save({ status: "done" }));
    await sync(await save({ status: "in_progress" }));
    await sync(await save({ assignee: "bob@agency.test" }));

    const kept = finish.mock.calls.map((call) => call[5]);
    expect(kept).toEqual([undefined, expect.any(Number), undefined]);
    expect(finish.mock.calls.every((call) => call[2] === "linearIssueId")).toBe(true);
  });

  it("does not send an unchanged status again for a save that gave way", async () => {
    const { linear, issueId, sync, save } = await linkedSetup();
    const held = holdFirst(linear, "updateIssue");

    const first = sync(await save({ status: "done" }));
    await vi.waitFor(() => expect(held.started()).toBe(1));
    expect((await sync(await save({ title: "Ship homepage" }))).status).toBe("superseded");
    held.release();
    await first;

    // Linear's answers carry no version here, so nothing tells that Linear still holds no one: the assignee is sent.
    expect(held.received).toEqual([
      { title: "Draft homepage", description: "Scope", status: "completed", assignee: null },
      { title: "Ship homepage", description: "Scope", assignee: null },
    ]);
    expect(linear.issues.get(issueId)).toMatchObject({ status: "completed", title: "Ship homepage" });
  });

  it("sends the status with every create, and not again with the push for a save made while it was created", async () => {
    const linear = createUuidLinearClient();
    const held = holdFirst(linear, "createIssue");
    const { tasks, syncLogs, task } = await setup();
    const sync = syncTaskToLinear({ tasks, syncLogs, getLinear: () => linear.client });
    const updates: Array<Partial<LinearOutboundIssue>> = [];
    const update = linear.client.updateIssue;
    linear.client.updateIssue = (id, input) => {
      updates.push(input);
      return update(id, input);
    };

    const first = sync(task);
    await vi.waitFor(() => expect(held.started()).toBe(1));
    const later = (await tasks.updateByTenantAndId("tenant-a", task.id, { assignee: "bob@agency.test" }))!;
    expect((await sync(later)).status).toBe("superseded");
    held.release();
    await first;

    expect(held.received.map((input) => input.status)).toEqual(["unstarted"]);
    expect(updates).toEqual([{ title: "Draft homepage", description: "Scope", assignee: "bob@agency.test" }]);
  });
});

describe("syncTaskToLinear keeps a canceled state through the Linear adapter", () => {
  const pushTwice = async (second: ScriptedStep[]) => {
    const { tasks, syncLogs, task } = await setup({ linearIssueId: ISSUE_ID });
    const { scripted, linear } = scriptedLinear([
      // The first push sends the status: the issue already has a state of that type.
      { json: { data: { issue: issueNode() } } },
      { json: issueBody("issueUpdate", { title: "Draft homepage" }) },
      ...second,
    ]);
    const sync = syncTaskToLinear({ tasks, syncLogs, getLinear: () => linear });
    expect((await sync(task)).status).toBe("synced");
    const saved = (await tasks.updateByTenantAndId("tenant-a", task.id, { title: "Ship homepage" }))!;
    return { scripted, result: await sync(saved), tasks, syncLogs, task };
  };

  it("adds no request, sends no state, and logs success for an issue canceled in Linear", async () => {
    const { scripted, result, syncLogs } = await pushTwice([
      { json: { data: { issue: issueNode({ state: { type: "canceled" } }) } } },
      { json: issueBody("issueUpdate", { title: "Ship homepage", state: { type: "canceled" } }) },
    ]);

    expect(result).toMatchObject({ status: "synced", linearIssueId: ISSUE_ID });
    expect(scripted.remaining()).toBe(0);
    expect(scripted.requests.map(operationOf)).toEqual(["Issue", "IssueUpdate", "Issue", "IssueUpdate"]);
    expect((scripted.requests[3]?.json as { variables: { input: object } }).variables.input).toEqual({
      title: "Ship homepage",
      description: "Scope",
      assigneeId: null,
    });
    expect((await syncLogs.listByTenant("tenant-a")).map((log) => log.outcome)).toEqual(["success", "success"]);
  });

  it("still relinks an issue in Linear's trash when the push leaves the status out", async () => {
    const NEW_ID = "3a7f4d5b-8c2e-4f60-9b1c-1d2e3f4a5b6c";
    const { scripted, result, tasks, task } = await pushTwice([
      { json: { data: { issue: issueNode({ trashed: true }) } } },
      { json: statesBody },
      { json: issueBody("issueCreate", { id: NEW_ID, identifier: "ENG-124", title: "Ship homepage" }) },
    ]);

    expect(result).toMatchObject({ status: "synced", linearIssueId: NEW_ID });
    expect(scripted.remaining()).toBe(0);
    expect(scripted.requests.map(operationOf)).toEqual([
      "Issue",
      "IssueUpdate",
      "Issue",
      "TeamWorkflowStates",
      "IssueCreate",
    ]);
    expect((await tasks.getByTenantAndId("tenant-a", task.id))?.linearIssueId).toBe(NEW_ID);
  });
});

/** Linear's versions of an issue, one later with every create or update, as its mutations answer them. */
const versions = () => {
  let at = Date.parse("2026-12-10T11:00:00.000Z");
  return () => new Date((at += 1));
};

/** The version of Linear's issue the Task's last push kept. */
const keptVersion = async (tasks: TaskRepository, task: Task) =>
  (await tasks.getLinearReportState(task.tenantId, task.id, new Date()))?.seenAt;

/** The version kept for each field. */
const keptFieldVersions = async (tasks: TaskRepository, task: Task) =>
  (await tasks.getLinearReportState(task.tenantId, task.id, new Date()))?.fieldSeenAt;

/** What a push keeps whose answer showed the issue holding the Task's assignee and status. */
const everyVersion = (version: Date | undefined) => ({ issue: version, status: version, assignee: version });

/** A Task linked to an issue the Linear double holds and stamps with versions, pushed once. */
const versionedSetup = async () => {
  const linear = createUuidLinearClient({}, { versionAt: versions() });
  const issue = await linear.client.createIssue({ title: "Draft homepage", description: "Scope", status: "unstarted", assignee: null });
  linear.calls.length = 0;
  const { tasks, syncLogs, task } = await setup({ linearIssueId: issue.id });
  const sync = syncTaskToLinear({ tasks, syncLogs, getLinear: () => linear.client });
  const save = async (patch: Parameters<typeof tasks.updateByTenantAndId>[2]) =>
    (await tasks.updateByTenantAndId("tenant-a", task.id, patch))!;
  const versionOf = () => linear.issues.get(issue.id)!.updatedAt;
  return { linear, tasks, syncLogs, task, issueId: issue.id, sync, save, versionOf };
};

describe("syncTaskToLinear keeps Linear's version of the issue", () => {
  it("keeps Linear's version with the finish of an update Linear carried out", async () => {
    const { tasks, task, sync, save, versionOf } = await versionedSetup();
    const finish = vi.spyOn(tasks, "finishTrackerPush");

    const result = await sync(await save({ status: "in_progress" }));

    expect(result.status).toBe("synced");
    expect(finish).toHaveBeenCalledExactlyOnceWith(
      "tenant-a",
      task.id,
      "linearIssueId",
      expect.any(String),
      { name: null, userId: null },
      1,
      everyVersion(versionOf()),
    );
    expect(await keptVersion(tasks, task)).toEqual(versionOf());
  });

  it("keeps Linear's version of a new issue with its link", async () => {
    const linear = createUuidLinearClient({}, { versionAt: versions() });
    const { tasks, syncLogs, task } = await setup();
    const link = vi.spyOn(tasks, "completeTrackerLink");

    const result = await syncTaskToLinear({ tasks, syncLogs, getLinear: () => linear.client })(task);

    const [issue] = [...linear.issues.values()];
    expect(result).toMatchObject({ status: "synced", linearIssueId: issue!.id });
    expect(link).toHaveBeenCalledExactlyOnceWith(
      "tenant-a",
      task.id,
      "linearIssueId",
      expect.any(String),
      issue!.id,
      { name: null, userId: null },
      0,
      everyVersion(issue!.updatedAt),
    );
    expect(await keptVersion(tasks, task)).toEqual(issue!.updatedAt);
  });

  it.each([
    ["refused", "not_performed" as const],
    ["did not answer", "unknown" as const],
  ])("keeps no new version after an update Linear %s", async (_label, outcome) => {
    const { linear, tasks, task, sync, save, versionOf } = await versionedSetup();
    await sync(await save({ status: "in_progress" }));
    const kept = versionOf();
    const update = linear.client.updateIssue;
    linear.client.updateIssue = async (id, input) => {
      linear.client.updateIssue = update;
      // Linear may have carried out an update it did not answer.
      if (outcome === "unknown") await update(id, input);
      throw new LinearClientError("Linear request failed (503)", { status: 503, outcome });
    };
    const finish = vi.spyOn(tasks, "finishTrackerPush");

    expect((await sync(await save({ status: "done" }))).status).toBe("failed");

    expect(finish).toHaveBeenCalledExactlyOnceWith("tenant-a", task.id, "linearIssueId", expect.any(String), undefined, undefined, undefined);
    expect(await keptVersion(tasks, task)).toEqual(kept);
  });

  it.each([
    ["Linear refused", "not_performed" as const],
    ["Linear may have carried out", "unknown" as const],
  ])("keeps no version after a create %s", async (_label, outcome) => {
    const { tasks, syncLogs, task } = await setup();
    const linear = createUuidLinearClient({}, { versionAt: versions() });
    linear.client.createIssue = async () => {
      throw new LinearClientError("Linear request failed (502)", { status: 502, outcome });
    };
    const finish = vi.spyOn(tasks, "finishTrackerPush");

    expect((await syncTaskToLinear({ tasks, syncLogs, getLinear: () => linear.client })(task)).status).toBe("failed");

    expect(finish.mock.calls).toEqual(
      outcome === "unknown" ? [] : [["tenant-a", task.id, "linearIssueId", expect.any(String), undefined, undefined, undefined]],
    );
    expect(await keptVersion(tasks, task)).toBeNull();
  });

  it("keeps no version for a push whose claim another push took over, or that gave way", async () => {
    const { linear, tasks, task, sync, save } = await versionedSetup();
    const held = holdFirst(linear, "updateIssue");

    const first = sync(await save({ status: "in_progress" }));
    await vi.waitFor(() => expect(held.started()).toBe(1));
    expect((await sync(await save({ status: "done" }))).status).toBe("superseded");
    await tasks.claimTrackerPush("tenant-a", task.id, "linearIssueId", {
      token: "takeover",
      now: new Date(Date.now() + TRACKER_LINK_CLAIM_TTL_MS),
    });
    held.release();

    expect((await first).status).toBe("synced");
    expect(held.received).toHaveLength(1);
    expect(await keptVersion(tasks, task)).toBeNull();
  });

  it("keeps no version when Linear's answer shows a status the push left out that Linear holds otherwise", async () => {
    const { linear, tasks, task, issueId, sync, save, versionOf } = await versionedSetup();
    await sync(await save({ status: "in_progress" }));
    const kept = versionOf();
    // Someone moves the issue on in Linear; its report has not arrived.
    linear.issues.set(issueId, { ...linear.issues.get(issueId)!, status: "completed", updatedAt: new Date(kept!.getTime() + 1) });

    const result = await sync(await save({ title: "Ship homepage" }));

    expect(result.status).toBe("synced");
    expect(linear.issues.get(issueId)).toMatchObject({ status: "completed", title: "Ship homepage" });
    expect(await keptVersion(tasks, task)).toEqual(kept);
  });

  it("keeps the version when the push left the status out and Linear holds a state AgencyOS has no equivalent for", async () => {
    const { linear, tasks, task, issueId, sync, save, versionOf } = await versionedSetup();
    await sync(await save({ status: "in_progress" }));
    linear.issues.set(issueId, { ...linear.issues.get(issueId)!, status: null });

    await sync(await save({ title: "Ship homepage" }));

    expect(linear.issues.get(issueId)).toMatchObject({ status: null, title: "Ship homepage" });
    expect(await keptVersion(tasks, task)).toEqual(versionOf());
  });

  it("keeps no version when no single Linear user matches the Task's assignee, and saves the null match as before", async () => {
    const { tasks, syncLogs, task } = await setup({ assignee: "Bob", linearIssueId: ISSUE_ID });
    const { linear } = scriptedLinear([
      { json: { data: { issue: issueNode({ assignee: alice }) } } },
      { json: { data: { users: { nodes: [] } } } },
      { json: issueBody("issueUpdate", { assignee: alice, updatedAt: "2026-12-10T11:00:00.001Z" }) },
    ]);

    await syncTaskToLinear({ tasks, syncLogs, getLinear: () => linear })(task);

    expect(await tasks.getLinearAssigneeMatch("tenant-a", task.id)).toEqual({ name: "Bob", userId: null });
    expect(await keptVersion(tasks, task)).toBeNull();
  });

  it("keeps the version Linear's answer carries through the adapter, and none when the answer carries none", async () => {
    const answered = await setup({ assignee: "alice", linearIssueId: ISSUE_ID });
    const withVersion = scriptedLinear([
      { json: { data: { issue: issueNode() } } },
      { json: { data: { users: { nodes: [alice] } } } },
      { json: issueBody("issueUpdate", { assignee: alice, updatedAt: "2026-12-10T11:00:00.001Z" }) },
    ]);
    const silent = await linkedSetup();

    await syncTaskToLinear({ ...answered, getLinear: () => withVersion.linear })(answered.task);
    await silent.sync(await silent.save({ status: "done" }));

    expect(await keptVersion(answered.tasks, answered.task)).toEqual(new Date("2026-12-10T11:00:00.001Z"));
    expect(await keptVersion(silent.tasks, silent.task)).toBeNull();
  });

  it("ends on the version of the push that sent the later save, not of the push it gave way to", async () => {
    const { linear, tasks, task, sync, save, versionOf } = await versionedSetup();
    const held = holdFirst(linear, "updateIssue");
    const finish = vi.spyOn(tasks, "finishTrackerPush");

    const first = sync(await save({ status: "in_progress" }));
    await vi.waitFor(() => expect(held.started()).toBe(1));
    expect((await sync(await save({ status: "done" }))).status).toBe("superseded");
    held.release();
    await first;

    const kept = finish.mock.calls.map((call) => call[6]?.issue);
    expect(kept).toHaveLength(2);
    expect(kept[0]!.getTime()).toBeLessThan(kept[1]!.getTime());
    expect(await keptVersion(tasks, task)).toEqual(versionOf());
  });
});

describe("syncTaskToLinear sends the assignee only when Linear does not hold it", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  /** A Task assigned `assignee`, linked to an issue the double stamps with versions; Alice is found as "jdoe" too. */
  const assignedSetup = async (assignee: string | null) => {
    const linear = createUuidLinearClient(
      { [alice.id]: ["jdoe", alice.email], [BOB_ID]: ["bob@agency.test"] },
      { versionAt: versions() },
    );
    const issue = await linear.client.createIssue({ title: "Draft homepage", description: "Scope", status: "unstarted", assignee: null });
    const { tasks, syncLogs, task } = await setup({ assignee, linearIssueId: issue.id });
    const sync = syncTaskToLinear({ tasks, syncLogs, getLinear: () => linear.client });
    const save = async (patch: Parameters<typeof tasks.updateByTenantAndId>[2]) =>
      (await tasks.updateByTenantAndId("tenant-a", task.id, patch))!;
    const inputs: Array<Partial<LinearOutboundIssue>> = [];
    const update = linear.client.updateIssue;
    linear.client.updateIssue = (id, input) => {
      inputs.push(input);
      return update(id, input);
    };
    const versionOf = () => linear.issues.get(issue.id)!.updatedAt!;
    return { linear, tasks, syncLogs, task, issueId: issue.id, sync, save, inputs, versionOf };
  };

  it.each([
    ["assigned to someone", "jdoe", "bob@agency.test", { name: "jdoe", userId: alice.id }],
    ["assigned to no one", null, "bob@agency.test", { name: null, userId: null }],
  ])(
    "leaves out the assignee Linear took from the last push of a Task %s, so a change made in Linear meanwhile stays, and keeps the saved match and the status's version only",
    async (_label, assignee, changedTo, match) => {
      const { linear, tasks, syncLogs, task, issueId, sync, save, inputs, versionOf } = await assignedSetup(assignee);
      await sync(await save({ status: "in_progress" }));
      const firstPush = versionOf();
      // Someone changes the assignee in Linear; Linear's report has not arrived.
      linear.issues.set(issueId, { ...linear.issues.get(issueId)!, assignee: changedTo, updatedAt: new Date(firstPush.getTime() + 1) });

      const result = await sync(await save({ status: "done" }));

      expect(result.status).toBe("synced");
      expect(inputs).toEqual([
        { title: "Draft homepage", description: "Scope", status: "started", assignee },
        { title: "Draft homepage", description: "Scope", status: "completed" },
      ]);
      expect(linear.issues.get(issueId)).toMatchObject({ status: "completed", assignee: changedTo });
      expect(await tasks.getLinearAssigneeMatch("tenant-a", task.id)).toEqual(match);
      expect(await keptFieldVersions(tasks, task)).toEqual({ status: versionOf(), assignee: firstPush });
      expect(await keptVersion(tasks, task)).toEqual(firstPush);
      const [entry] = await syncLogs.listByTenant("tenant-a");
      expect(entry).toMatchObject({ outcome: "success", details: { assigneeSent: false } });
    },
  );

  it("keeps every version when Linear still holds the assignee it took, and sends the assignee again once the Task's changes", async () => {
    const { tasks, task, sync, save, inputs, versionOf } = await assignedSetup("jdoe");
    await sync(await save({ status: "in_progress" }));

    await sync(await save({ title: "Ship homepage" }));
    const left = versionOf();
    await sync(await save({ assignee: "bob@agency.test" }));
    await sync(await save({ assignee: "jdoe" }));

    expect(inputs.map((input) => input.assignee)).toEqual(["jdoe", undefined, "bob@agency.test", "jdoe"]);
    expect(inputs[1]).not.toHaveProperty("assignee");
    expect(await keptFieldVersions(tasks, task)).toEqual({ status: versionOf(), assignee: versionOf() });
    expect(left.getTime()).toBeLessThan(versionOf().getTime());
  });

  it("sends the assignee again after taking over the expired claim of a push Linear carried out but whose finish was not written", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const { linear, tasks, issueId, sync, save, inputs } = await assignedSetup("jdoe");
    await sync(await save({ status: "in_progress" }));
    // Linear assigns Bob, but the push's finish cannot be written, so its claim holds until it expires.
    vi.spyOn(tasks, "finishTrackerPush").mockRejectedValueOnce(new Error("storage unavailable"));
    await sync(await save({ assignee: "bob@agency.test" }));
    vi.setSystemTime(Date.now() + TRACKER_LINK_CLAIM_TTL_MS);

    await sync(await save({ assignee: "jdoe" }));

    expect(inputs.map((input) => input.assignee)).toEqual(["jdoe", "bob@agency.test", "jdoe"]);
    expect(linear.issues.get(issueId)).toMatchObject({ assignee: "jdoe" });
  });

  it("sends an assignee that no single Linear user matches with every push, as before", async () => {
    const { sync, save, inputs } = await assignedSetup("carol@agency.test");

    await sync(await save({ status: "in_progress" }));
    await sync(await save({ status: "done" }));

    expect(inputs.map((input) => input.assignee)).toEqual(["carol@agency.test", "carol@agency.test"]);
  });

  it("leaves the assignee out through the adapter without asking Linear's users query, and keeps the issue's version from the user Linear names", async () => {
    const { tasks, syncLogs, task } = await setup({ assignee: "jdoe", linearIssueId: ISSUE_ID });
    const aliceByDisplayName = { ...alice, displayName: "jdoe" };
    const { scripted, linear } = scriptedLinear([
      { json: { data: { issue: issueNode() } } },
      { json: { data: { users: { nodes: [aliceByDisplayName] } } } },
      { json: issueBody("issueUpdate", { assignee: aliceByDisplayName, updatedAt: "2026-12-10T11:00:00.001Z" }) },
      { json: { data: { issue: issueNode({ assignee: aliceByDisplayName }) } } },
      { json: issueBody("issueUpdate", { title: "Ship homepage", assignee: aliceByDisplayName, updatedAt: "2026-12-10T11:00:00.002Z" }) },
    ]);
    const sync = syncTaskToLinear({ tasks, syncLogs, getLinear: () => linear });

    await sync(task);
    await sync((await tasks.updateByTenantAndId("tenant-a", task.id, { title: "Ship homepage" }))!);

    expect(scripted.remaining()).toBe(0);
    expect(scripted.requests.map(operationOf)).toEqual(["Issue", "UsersByName", "IssueUpdate", "Issue", "IssueUpdate"]);
    expect((scripted.requests[4]?.json as { variables: { input: object } }).variables.input).toEqual({
      title: "Ship homepage",
      description: "Scope",
    });
    const second = new Date("2026-12-10T11:00:00.002Z");
    // A push that left the assignee out wrote none: the assignee's version stays that of the push that sent it.
    expect(await keptFieldVersions(tasks, task)).toEqual({ status: second, assignee: new Date("2026-12-10T11:00:00.001Z") });
    expect(await keptVersion(tasks, task)).toEqual(second);
  });
});
