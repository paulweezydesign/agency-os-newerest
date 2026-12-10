import { describe, expect, it, vi } from "vitest";
import { createScriptedFetch } from "@/lib/integrations/testing/scripted-fetch";
import { createInMemoryTaskRepository } from "@/lib/tasks/task-repository";
import type { Task } from "@/lib/tasks/schemas";
import { MondayClientError, type MondayClient, type MondayItem } from "./monday-client";
import { createMondayHttpClient } from "./monday-http-client";
import { syncTaskToMonday } from "./push-task-to-monday";
import { createInMemorySyncLogRepository } from "./sync-log-repository";
import { createNumericMondayClient } from "./testing/numeric-monday-client";

const MAY_EXIST =
  "The item may already exist in Monday.com. If it does, delete it there, because AgencyOS creates another item on the first save of this Task more than 5 minutes after this attempt.";

const setup = async (
  monday: MondayClient | null,
  taskOverrides: { mondayItemId?: string | null; title?: string; description?: string } = {},
) => {
  const tasks = createInMemoryTaskRepository();
  const syncLogs = createInMemorySyncLogRepository();
  const getMonday = vi.fn(() => monday);
  const task = await tasks.create({
    tenantId: "tenant-a",
    projectId: "project-1",
    title: "Draft homepage",
    description: "Scope",
    status: "in_progress",
    assignee: "alice@agency.test",
    ...taskOverrides,
  });
  return {
    tasks,
    syncLogs,
    getMonday,
    task,
    sync: syncTaskToMonday({ tasks, syncLogs, getMonday }),
    stored: () => tasks.getByTenantAndId("tenant-a", task.id),
    logs: () => syncLogs.listByTenant("tenant-a"),
  };
};

const failingClient = (error: unknown): MondayClient => ({
  readItem: async () => {
    throw error;
  },
  createItem: async () => {
    throw error;
  },
  updateItem: async () => {
    throw error;
  },
});

describe("syncTaskToMonday", () => {
  it("creates a Monday.com item and stores its id on the Task", async () => {
    const monday = createNumericMondayClient();
    const { sync, task, stored, logs } = await setup(monday.client);

    const result = await sync(task);

    expect(result).toMatchObject({ status: "synced", mondayItemId: "2000000001" });
    expect(result.task.mondayItemId).toBe("2000000001");
    expect(monday.items.get("2000000001")).toEqual({
      id: "2000000001",
      title: "Draft homepage",
      description: "Scope",
      status: "working_on_it",
      assignee: "alice@agency.test",
    });
    expect((await stored())?.mondayItemId).toBe("2000000001");
    expect(await logs()).toEqual([
      expect.objectContaining({
        direction: "outbound",
        outcome: "success",
        taskId: task.id,
        mondayItemId: "2000000001",
      }),
    ]);
  });

  it("updates the linked item", async () => {
    const monday = createNumericMondayClient();
    const item = await monday.client.createItem({
      title: "Draft homepage",
      description: "Scope",
      status: "not_started",
      assignee: null,
    });
    const { sync, task } = await setup(monday.client, { mondayItemId: item.id });

    const result = await sync(task);

    expect(result).toMatchObject({ status: "synced", mondayItemId: item.id });
    expect(monday.calls.at(-1)).toEqual({ method: "updateItem", id: item.id });
    expect(monday.items.get(item.id)).toMatchObject({
      status: "working_on_it",
      assignee: "alice@agency.test",
    });
  });

  it("treats an id saved by the in-memory stand-in as unlinked and creates an item", async () => {
    const monday = createNumericMondayClient();
    const { sync, task, stored } = await setup(monday.client, { mondayItemId: "mon-3" });

    const result = await sync(task);

    expect(monday.calls).toEqual([{ method: "createItem" }]);
    expect(result).toMatchObject({ status: "synced", mondayItemId: "2000000001" });
    expect((await stored())?.mondayItemId).toBe("2000000001");
  });

  it("mirrors a Task whose item was deleted in Monday.com to a new item and relinks it", async () => {
    const monday = createNumericMondayClient();
    const { sync, task, stored, logs } = await setup(monday.client, { mondayItemId: "1999999999" });

    const result = await sync(task);

    expect(monday.calls).toEqual([
      { method: "updateItem", id: "1999999999" },
      { method: "createItem" },
    ]);
    expect(result).toMatchObject({ status: "synced", mondayItemId: "2000000001" });
    expect((await stored())?.mondayItemId).toBe("2000000001");
    expect(await logs()).toEqual([
      expect.objectContaining({
        outcome: "success",
        mondayItemId: "2000000001",
        message:
          "Monday.com item 1999999999 no longer exists, so the Task was mirrored to a new item and linked to it",
        details: expect.objectContaining({ replacedMondayItemId: "1999999999" }),
      }),
    ]);
  });

  it("keeps the old link and logs an error when the replacement item cannot be created", async () => {
    const monday = createNumericMondayClient();
    monday.client.createItem = async () => {
      throw new MondayClientError("Monday.com refused create_item: Board not found.", {
        code: "InvalidBoardIdException",
        outcome: "not_performed",
      });
    };
    const { sync, task, stored, logs } = await setup(monday.client, { mondayItemId: "1999999999" });

    const result = await sync(task);

    expect(result).toEqual({ status: "failed", task });
    expect((await stored())?.mondayItemId).toBe("1999999999");
    expect(await logs()).toEqual([
      expect.objectContaining({
        outcome: "error",
        mondayItemId: "1999999999",
        message:
          "Monday.com item 1999999999 no longer exists, and a new item could not be created: Monday.com refused create_item: Board not found.",
        details: expect.objectContaining({ code: "InvalidBoardIdException" }),
      }),
    ]);
  });

  it("warns that the replacement may exist when Monday.com may have created it", async () => {
    const monday = createNumericMondayClient();
    monday.client.createItem = async () => {
      throw new MondayClientError("Monday.com did not answer within 10000ms", { outcome: "unknown" });
    };
    const { sync, task, logs } = await setup(monday.client, { mondayItemId: "1999999999" });

    const result = await sync(task);

    expect(result).toEqual({ status: "failed", task });
    expect(await logs()).toEqual([
      expect.objectContaining({
        outcome: "error",
        mondayItemId: "1999999999",
        message: `Monday.com item 1999999999 no longer exists, and a new item could not be created: Monday.com did not answer within 10000ms. ${MAY_EXIST}`,
      }),
    ]);
  });

  it("does not replace an item when Monday.com may have carried out the update", async () => {
    const error = new MondayClientError("Monday.com answered with 502.", {
      status: 502,
      code: "ResourceNotFoundException",
      outcome: "unknown",
    });
    const monday = failingClient(error);
    const createItem = vi.spyOn(monday, "createItem");
    const { sync, task, logs } = await setup(monday, { mondayItemId: "1999999999" });

    const result = await sync(task);

    expect(result.status).toBe("failed");
    expect(createItem).not.toHaveBeenCalled();
    expect(await logs()).toEqual([
      expect.objectContaining({ outcome: "error", details: expect.objectContaining({ outcome: "unknown" }) }),
    ]);
  });

  it("skips without a sync log entry or a claim while Monday.com is not connected", async () => {
    const { sync, task, tasks, logs } = await setup(null);
    const claim = vi.spyOn(tasks, "claimTrackerLink");

    const result = await sync(task);

    expect(result).toEqual({ status: "skipped", task });
    expect(claim).not.toHaveBeenCalled();
    expect(await logs()).toEqual([]);
  });

  it("records a provider failure as an error and returns the Task as saved", async () => {
    const error = new MondayClientError("Monday.com refused create_item: Column value is invalid.", {
      status: 200,
      code: "ColumnValueException",
      outcome: "not_performed",
    });
    const { sync, task, stored, logs } = await setup(failingClient(error));

    const result = await sync(task);

    expect(result).toEqual({ status: "failed", task });
    expect((await stored())?.mondayItemId).toBeNull();
    expect(await logs()).toEqual([
      expect.objectContaining({
        direction: "outbound",
        outcome: "error",
        message:
          "Could not create the Monday.com item: Monday.com refused create_item: Column value is invalid.",
        details: expect.objectContaining({
          outcome: "not_performed",
          status: 200,
          code: "ColumnValueException",
        }),
      }),
    ]);
  });

  it("names only the class of an unexpected error", async () => {
    const { sync, task, logs } = await setup(
      failingClient(new TypeError("mongodb://user:secret@db.example/agencyos")),
    );

    await sync(task);

    const [log] = await logs();
    expect(log?.message).toBe(
      `Could not create the Monday.com item: an unexpected error stopped the sync. ${MAY_EXIST}`,
    );
    expect(JSON.stringify(log)).not.toContain("secret");
  });

  it("never throws when the sync log cannot be written", async () => {
    const monday = createNumericMondayClient();
    const { sync, task, syncLogs } = await setup(monday.client);
    vi.spyOn(syncLogs, "append").mockRejectedValue(new Error("Synthetic storage unavailable"));
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);

    await expect(sync(task)).resolves.toMatchObject({ status: "synced" });
    expect(consoleError).toHaveBeenCalledWith(
      "[monday-sync] could not record the success sync log entry: Error",
    );
    consoleError.mockRestore();
  });

  it("logs an error when the new item's link cannot be saved", async () => {
    const monday = createNumericMondayClient();
    const { sync, task, tasks, logs } = await setup(monday.client);
    vi.spyOn(tasks, "completeTrackerLink").mockResolvedValueOnce(null);

    const result = await sync(task);

    expect(result).toEqual({ status: "failed", task });
    expect(await logs()).toEqual([
      expect.objectContaining({ outcome: "error", mondayItemId: "2000000001" }),
    ]);
  });

  it("sends a long title and description shortened to Monday.com's limits", async () => {
    const monday = createNumericMondayClient();
    const { sync, task, stored } = await setup(monday.client, {
      title: "t".repeat(300),
      description: "d".repeat(2_500),
    });

    await sync(task);

    const item = monday.items.get("2000000001");
    expect(item?.title).toBe(`${"t".repeat(254)}…`);
    expect(item?.description).toBe(`${"d".repeat(1_999)}…`);
    expect(await stored()).toMatchObject({ title: "t".repeat(300), description: "d".repeat(2_500) });
  });
});

/** A client whose createItem waits until `release` is called. */
const slowCreate = () => {
  const monday = createNumericMondayClient();
  const create = monday.client.createItem;
  let release = () => undefined as void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const started = { count: 0 };
  monday.client.createItem = async (input) => {
    started.count += 1;
    await gate;
    return create(input);
  };
  return { monday, started, release: () => release() };
};

describe("syncTaskToMonday when saves race", () => {
  it("creates one item for two saves of an unlinked Task, and sends the later save on", async () => {
    const { monday, release } = slowCreate();
    const { sync, task, tasks, stored, logs } = await setup(monday.client);

    const first = sync(task);
    // A second save lands while the first is still creating the item.
    const second = (await tasks.updateByTenantAndId("tenant-a", task.id, { status: "done" }))!;
    const secondResult = await sync(second);
    release();
    const firstResult = await first;

    expect(secondResult).toEqual({ status: "superseded", task: second });
    expect(firstResult).toMatchObject({ status: "synced", mondayItemId: "2000000001" });
    expect(monday.calls).toEqual([
      { method: "createItem" },
      { method: "updateItem", id: "2000000001" },
    ]);
    expect(monday.items.get("2000000001")).toMatchObject({ status: "done" });
    expect((await stored())?.mondayItemId).toBe("2000000001");
    expect((await logs()).map((log) => log.outcome)).toEqual(["success", "success"]);
  });

  it("creates one replacement when two saves find the linked item deleted", async () => {
    const { monday, started, release } = slowCreate();
    const { sync, task } = await setup(monday.client, { mondayItemId: "1999999999" });

    const results = Promise.all([sync(task), sync(task)]);
    await vi.waitFor(() => expect(started.count).toBe(1));
    release();

    expect((await results).map((result) => result.status).sort()).toEqual(["superseded", "synced"]);
    expect(monday.calls.filter((call) => call.method === "createItem")).toHaveLength(1);
  });

  it("gives the claim up when Monday.com refused the create, so the next save creates the item", async () => {
    const monday = createNumericMondayClient();
    const create = monday.client.createItem;
    monday.client.createItem = async () => {
      throw new MondayClientError("Monday.com refused create_item: Column value is invalid.", {
        code: "ColumnValueException",
        outcome: "not_performed",
      });
    };
    const { sync, task, stored } = await setup(monday.client);
    expect((await sync(task)).status).toBe("failed");

    monday.client.createItem = create;
    const retry = await sync(task);

    expect(retry).toMatchObject({ status: "synced", mondayItemId: "2000000001" });
    expect((await stored())?.mondayItemId).toBe("2000000001");
  });

  it("keeps the claim when Monday.com may have created the item, so the next save does not create another", async () => {
    let creates = 0;
    const monday: MondayClient = {
      ...failingClient(new Error("not used")),
      createItem: async (): Promise<MondayItem> => {
        creates += 1;
        throw new MondayClientError("Monday.com answered with 502.", { status: 502, outcome: "unknown" });
      },
    };
    const { sync, task, logs } = await setup(monday);

    const first = await sync(task);
    const second = await sync(task);

    expect(first.status).toBe("failed");
    expect(second).toEqual({ status: "superseded", task });
    expect(creates).toBe(1);
    expect(await logs()).toEqual([
      expect.objectContaining({
        outcome: "error",
        message: `Could not create the Monday.com item: Monday.com answered with 502. ${MAY_EXIST}`,
        details: expect.objectContaining({ outcome: "unknown" }),
      }),
    ]);
  });

  it("logs an error and creates nothing when the claim cannot be written", async () => {
    const monday = createNumericMondayClient();
    const { sync, task, tasks, logs } = await setup(monday.client);
    vi.spyOn(tasks, "claimTrackerLink").mockRejectedValueOnce(new Error("mongodb://user:secret@db"));

    const result = await sync(task);

    expect(result).toEqual({ status: "failed", task });
    expect(monday.calls).toEqual([]);
    const [log] = await logs();
    expect(log).toMatchObject({ outcome: "error", details: expect.objectContaining({ error: "Error" }) });
    expect(JSON.stringify(log)).not.toContain("secret");
  });

  it("returns the Task as linked when the save is the only one", async () => {
    const monday = createNumericMondayClient();
    const { sync, task } = await setup(monday.client);

    const result = await sync(task);

    expect(result.task).toMatchObject<Partial<Task>>({ id: task.id, mondayItemId: "2000000001" });
  });
});

describe("syncTaskToMonday with the Monday.com adapter", () => {
  const ITEM_ID = "9876543210";
  const NEW_ITEM_ID = "9876543211";
  // The "Error only" sample of the Error handling guide, for an item id that no longer exists:
  // https://developer.monday.com/api-reference/docs/error-handling
  const itemNotFound = {
    errors: [
      {
        message: "Item not found",
        locations: [{ line: 2, column: 3 }],
        path: ["change_multiple_column_values"],
        extensions: { code: "ResourceNotFoundException", error_data: {}, status_code: 200 },
      },
    ],
    data: { change_multiple_column_values: null },
    account_id: 18888528,
  };
  const created = {
    data: {
      create_item: {
        id: NEW_ITEM_ID,
        name: "Draft homepage",
        column_values: [{ id: "status", text: "Working on it" }],
      },
    },
    account_id: 18888528,
  };

  it("relinks a Task whose item was deleted, sending the update once and then one create", async () => {
    const scripted = createScriptedFetch([{ json: itemNotFound }, { json: created }]);
    const monday = createMondayHttpClient(
      { MONDAY_API_TOKEN: "test-token", MONDAY_BOARD_ID: "1234567890" },
      { fetch: scripted.fetch, sleep: async () => undefined },
    );
    const { sync, task, stored } = await setup(monday, { mondayItemId: ITEM_ID });

    const result = await sync(task);

    expect(result).toMatchObject({ status: "synced", mondayItemId: NEW_ITEM_ID });
    expect(scripted.remaining()).toBe(0);
    expect(scripted.requests.map((request) => (request.json as { variables: { itemId?: string } }).variables.itemId)).toEqual([
      ITEM_ID,
      undefined,
    ]);
    expect(scripted.requests[1]?.body).toContain("create_item");
    expect((await stored())?.mondayItemId).toBe(NEW_ITEM_ID);
  });

  it("warns that the item may exist when create_item comes back with a 5xx", async () => {
    // A transport-layer 500 with an errors array, as the Error handling guide describes:
    // https://developer.monday.com/api-reference/docs/error-handling
    const scripted = createScriptedFetch([
      { status: 500, json: { errors: [{ message: "Internal server error" }] } },
    ]);
    const monday = createMondayHttpClient(
      { MONDAY_API_TOKEN: "test-token", MONDAY_BOARD_ID: "1234567890" },
      { fetch: scripted.fetch, sleep: async () => undefined },
    );
    const { sync, task, stored, logs } = await setup(monday);

    const result = await sync(task);

    expect(result).toEqual({ status: "failed", task });
    expect(scripted.remaining()).toBe(0);
    expect((await stored())?.mondayItemId).toBeNull();
    const [log] = await logs();
    expect(log).toMatchObject({
      outcome: "error",
      message: `Could not create the Monday.com item: Tracker mirror (Monday.com) request failed (500): Internal server error. ${MAY_EXIST}`,
      details: { outcome: "unknown", status: 500 },
    });
    expect(JSON.stringify(log)).not.toContain("test-token");
  });
});
