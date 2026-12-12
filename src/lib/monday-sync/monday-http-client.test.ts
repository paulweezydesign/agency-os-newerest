import { afterEach, describe, expect, it, vi } from "vitest";
import { IntegrationNotConfiguredError } from "@/lib/integrations/errors";
import type { IntegrationValues } from "@/lib/integrations/registry";
import {
  createScriptedFetch,
  type RecordedRequest,
  type ScriptedStep,
} from "@/lib/integrations/testing/scripted-fetch";
import { getConnectedMondayClient, getMondayClient } from "./get-monday-client";
import { MondayClientError } from "./monday-client";
import {
  createMondayHttpClient,
  verifyMondayConnection,
} from "./monday-http-client";

const TOKEN = "test-token";
const BOARD_ID = "1234567890";
const ITEM_ID = "9876543210";

type MondayConfig = IntegrationValues<"monday">;

const minimalConfig: MondayConfig = {
  MONDAY_API_TOKEN: TOKEN,
  MONDAY_BOARD_ID: BOARD_ID,
};

const fullConfig: MondayConfig = {
  ...minimalConfig,
  MONDAY_STATUS_COLUMN_ID: "status",
  MONDAY_DESCRIPTION_COLUMN_ID: "long_text",
  MONDAY_ASSIGNEE_COLUMN_ID: "text",
};

const expectedHeaders = {
  authorization: TOKEN,
  "content-type": "application/json",
  "api-version": "2026-10",
};

const input = {
  title: "Draft homepage",
  description: "Scope agreed with the client.",
  status: "working_on_it" as const,
  assignee: "alice@agency.test",
};

// Modelled on the item fields and the column value examples in the Items,
// Status, Long Text and Text references, plus the account_id and request_id
// every answer carries.
const itemBody = (
  field: string,
  overrides: Record<string, unknown> = {},
  columnValues: unknown[] = [
    { id: "status", text: "Working on it" },
    { id: "long_text", text: "Scope agreed with the client." },
    { id: "text", text: "alice@agency.test" },
  ],
) => ({
  data: {
    [field]: {
      id: ITEM_ID,
      name: "Draft homepage",
      column_values: columnValues,
      ...overrides,
    },
  },
  account_id: 18888528,
  extensions: { request_id: "test-request-id" },
});

// The "Error only" sample of the Error handling guide.
const graphqlError = (message: string, code: string, statusCode = 200) => ({
  errors: [
    {
      message,
      locations: [{ line: 2, column: 3 }],
      path: ["create_item"],
      extensions: { code, error_data: {}, status_code: statusCode },
    },
  ],
  account_id: 18888528,
});

const setup = (steps: ScriptedStep[], config: MondayConfig = fullConfig) => {
  const scripted = createScriptedFetch(steps);
  const waits: number[] = [];
  const deps = {
    fetch: scripted.fetch,
    sleep: async (ms: number) => {
      waits.push(ms);
    },
  };
  return {
    scripted,
    waits,
    deps,
    monday: createMondayHttpClient(config, deps),
  };
};

const capture = async (promise: Promise<unknown>): Promise<MondayClientError> => {
  try {
    await promise;
  } catch (error) {
    if (error instanceof MondayClientError) return error;
    throw error;
  }
  throw new Error("Expected the Monday.com call to fail");
};

const variablesOf = (request: RecordedRequest | undefined) =>
  (request?.json as { variables: Record<string, unknown> }).variables;

const columnValuesOf = (request: RecordedRequest | undefined): unknown =>
  JSON.parse(variablesOf(request).columnValues as string);

const queryOf = (request: RecordedRequest | undefined): string =>
  (request?.json as { query: string }).query;

describe("Monday HTTP client createItem", () => {
  it("posts one create_item mutation with the token, the pinned API version and the column values", async () => {
    const { scripted, monday } = setup([{ json: itemBody("create_item") }]);

    await monday.createItem(input);

    expect(scripted.requests).toHaveLength(1);
    const [request] = scripted.requests;
    expect(request).toMatchObject({
      url: "https://api.monday.com/v2",
      method: "POST",
      headers: expectedHeaders,
    });
    expect(Object.keys(request!.headers).sort()).toEqual(
      Object.keys(expectedHeaders).sort(),
    );
    expect(queryOf(request)).toContain(
      "create_item(board_id: $boardId, item_name: $itemName, column_values: $columnValues)",
    );
    expect(queryOf(request)).toContain("column_values(ids: $columnIds)");
    expect(variablesOf(request)).toEqual({
      boardId: BOARD_ID,
      itemName: "Draft homepage",
      columnValues: expect.any(String),
      columnIds: ["status", "long_text", "text"],
    });
    expect(columnValuesOf(request)).toEqual({
      status: { label: "Working on it" },
      long_text: { text: "Scope agreed with the client." },
      text: "alice@agency.test",
    });
  });

  it("returns the item Monday.com created, read from its answer", async () => {
    const { monday } = setup([{ json: itemBody("create_item") }]);

    await expect(monday.createItem(input)).resolves.toEqual({
      id: ITEM_ID,
      title: "Draft homepage",
      description: "Scope agreed with the client.",
      status: "working_on_it",
      assignee: "alice@agency.test",
    });
  });

  it("mirrors only the status when no description or assignee column is set", async () => {
    const { scripted, monday } = setup(
      [
        {
          json: itemBody("create_item", {}, [{ id: "status", text: "Not started" }]),
        },
      ],
      minimalConfig,
    );

    const item = await monday.createItem({ ...input, status: "not_started" });

    expect(columnValuesOf(scripted.requests[0])).toEqual({
      status: { label: "Not started" },
    });
    expect(variablesOf(scripted.requests[0]).columnIds).toEqual(["status"]);
    expect(item).toEqual({
      id: ITEM_ID,
      title: "Draft homepage",
      description: "",
      status: "not_started",
      assignee: null,
    });
  });

  it("uses the configured status column and labels", async () => {
    const { scripted, monday } = setup(
      [
        {
          json: itemBody("create_item", {}, [{ id: "color_mkq1a2b3", text: "Shipped" }]),
        },
      ],
      {
        ...minimalConfig,
        MONDAY_STATUS_COLUMN_ID: "color_mkq1a2b3",
        MONDAY_STATUS_LABEL_TODO: "Backlog",
        MONDAY_STATUS_LABEL_IN_PROGRESS: "Doing",
        MONDAY_STATUS_LABEL_DONE: "Shipped",
      },
    );

    const item = await monday.createItem({ ...input, status: "done" });

    expect(columnValuesOf(scripted.requests[0])).toEqual({
      color_mkq1a2b3: { label: "Shipped" },
    });
    expect(item.status).toBe("done");
  });

  it("leaves the description and assignee columns empty for an empty description and no assignee", async () => {
    const { scripted, monday } = setup([
      {
        json: itemBody("create_item", {}, [
          { id: "status", text: "Not started" },
          { id: "long_text", text: "" },
          { id: "text", text: "" },
        ]),
      },
    ]);

    const item = await monday.createItem({
      title: "Draft homepage",
      description: "",
      status: "not_started",
      assignee: null,
    });

    expect(columnValuesOf(scripted.requests[0])).toEqual({
      status: { label: "Not started" },
    });
    expect(item).toMatchObject({ description: "", assignee: null });
  });

  it("clears the description and assignee columns for a blank description and assignee", async () => {
    const { scripted, monday } = setup([
      {
        json: itemBody("change_multiple_column_values", {}, [
          { id: "status", text: "Working on it" },
          { id: "long_text", text: "" },
          { id: "text", text: "" },
        ]),
      },
    ]);

    await monday.updateItem(ITEM_ID, { description: " ", assignee: "   " });

    expect(columnValuesOf(scripted.requests[0])).toEqual({
      long_text: null,
      text: null,
    });
  });

  it.each([
    { title: "   ", message: "A Monday.com item needs a name." },
    {
      title: "x".repeat(256),
      message: "A Monday.com item name has at most 255 characters. Shorten the task title.",
    },
  ])("refuses an unusable item name before sending anything", async ({ title, message }) => {
    const { scripted, monday } = setup([]);

    const error = await capture(monday.createItem({ ...input, title }));

    expect(error.message).toBe(message);
    expect(error.outcome).toBe("not_performed");
    expect(scripted.requests).toHaveLength(0);
  });

  it("refuses a description longer than a long text column holds before sending anything", async () => {
    const { scripted, monday } = setup([]);

    const error = await capture(
      monday.createItem({ ...input, description: "x".repeat(2_001) }),
    );

    expect(error.message).toBe(
      "A Monday.com long text column holds at most 2000 characters. Shorten the task description.",
    );
    expect(scripted.requests).toHaveLength(0);
  });
});

describe("Monday HTTP client updateItem", () => {
  it("sends only the fields it was given to change_multiple_column_values", async () => {
    const { scripted, monday } = setup([
      {
        json: itemBody("change_multiple_column_values", {}, [
          { id: "status", text: "Done" },
          { id: "long_text", text: "Scope agreed with the client." },
          { id: "text", text: "alice@agency.test" },
        ]),
      },
    ]);

    const item = await monday.updateItem(ITEM_ID, { status: "done" });

    expect(scripted.requests).toHaveLength(1);
    const [request] = scripted.requests;
    expect(request).toMatchObject({
      url: "https://api.monday.com/v2",
      method: "POST",
      headers: expectedHeaders,
    });
    expect(queryOf(request)).toContain(
      "change_multiple_column_values(board_id: $boardId, item_id: $itemId, column_values: $columnValues)",
    );
    expect(variablesOf(request)).toEqual({
      boardId: BOARD_ID,
      itemId: ITEM_ID,
      columnValues: JSON.stringify({ status: { label: "Done" } }),
      columnIds: ["status", "long_text", "text"],
    });
    expect(item).toEqual({
      id: ITEM_ID,
      title: "Draft homepage",
      description: "Scope agreed with the client.",
      status: "done",
      assignee: "alice@agency.test",
    });
  });

  it("renames the item through the name column and clears the assignee", async () => {
    const { scripted, monday } = setup([
      {
        json: itemBody("change_multiple_column_values", { name: "Ship homepage" }, [
          { id: "status", text: "Working on it" },
          { id: "long_text", text: "" },
          { id: "text", text: "" },
        ]),
      },
    ]);

    const item = await monday.updateItem(ITEM_ID, {
      title: "Ship homepage",
      assignee: null,
    });

    expect(columnValuesOf(scripted.requests[0])).toEqual({
      text: null,
      name: "Ship homepage",
    });
    expect(item).toMatchObject({ title: "Ship homepage", assignee: null });
  });

  it("reads the item instead of sending an empty change when nothing it was given is mirrored", async () => {
    const { scripted, monday } = setup(
      [
        { status: 503 },
        {
          json: {
            data: {
              items: [
                {
                  id: ITEM_ID,
                  name: "Draft homepage",
                  column_values: [{ id: "status", text: "Done" }],
                },
              ],
            },
            account_id: 18888528,
          },
        },
      ],
      minimalConfig,
    );

    const item = await monday.updateItem(ITEM_ID, {
      description: "Not mirrored",
      assignee: "bob@agency.test",
    });

    expect(scripted.requests).toHaveLength(2);
    expect(queryOf(scripted.requests[1])).toContain("items(ids: [$itemId])");
    expect(variablesOf(scripted.requests[1])).toEqual({
      itemId: ITEM_ID,
      columnIds: ["status"],
    });
    expect(item).toEqual({
      id: ITEM_ID,
      title: "Draft homepage",
      description: "",
      status: "done",
      assignee: null,
    });
  });

  it("reports an item Monday.com does not have when reading it", async () => {
    const { monday } = setup(
      [{ json: { data: { items: [] }, account_id: 18888528 } }],
      minimalConfig,
    );

    const error = await capture(monday.updateItem(ITEM_ID, {}));

    expect(error.message).toBe(
      `Monday.com has no item ${ITEM_ID} that the user of MONDAY_API_TOKEN can see.`,
    );
    expect(error.outcome).toBe("not_performed");
  });

  it("refuses an id that is not a Monday.com item id before sending anything", async () => {
    const { scripted, monday } = setup([]);

    const error = await capture(monday.updateItem("mon-1", { status: "done" }));

    expect(error.message).toBe(
      "That is not a Monday.com item id. Item ids are numbers, such as 1234567890.",
    );
    expect(scripted.requests).toHaveLength(0);
  });
});

describe("Monday HTTP client readItem", () => {
  const itemsBody = (columnValues: unknown[]) => ({
    data: {
      items: [{ id: ITEM_ID, name: "Draft homepage", column_values: columnValues }],
    },
    account_id: 18888528,
  });

  it("reads the item with one items query and changes nothing", async () => {
    const { scripted, monday } = setup([
      {
        json: itemsBody([
          { id: "status", text: "Done" },
          { id: "long_text", text: "Scope" },
          { id: "text", text: " bob@agency.test " },
        ]),
      },
    ]);

    const item = await monday.readItem(ITEM_ID);

    expect(scripted.requests).toHaveLength(1);
    expect(queryOf(scripted.requests[0])).toMatch(/^query Item\(/);
    expect(variablesOf(scripted.requests[0])).toEqual({
      itemId: ITEM_ID,
      columnIds: ["status", "long_text", "text"],
    });
    expect(item).toEqual({
      id: ITEM_ID,
      title: "Draft homepage",
      description: "Scope",
      status: "done",
      statusLabel: "Done",
      assignee: "bob@agency.test",
    });
  });

  it.each([
    { label: "Stuck", text: "Stuck" },
    { label: "an empty status", text: null },
  ])("reads an item whose status is $label, with no AgencyOS status and the assignee intact", async ({ text }) => {
    const { monday } = setup([
      {
        json: itemsBody([
          { id: "status", text },
          { id: "long_text", text: "" },
          { id: "text", text: "New Person" },
        ]),
      },
    ]);

    await expect(monday.readItem(ITEM_ID)).resolves.toEqual({
      id: ITEM_ID,
      title: "Draft homepage",
      description: "",
      status: null,
      statusLabel: text,
      assignee: "New Person",
    });
  });

  it("retries the read when Monday.com is briefly unavailable", async () => {
    const { scripted, monday } = setup([
      { status: 503 },
      { json: itemsBody([{ id: "status", text: "Working on it" }]) },
    ], minimalConfig);

    await expect(monday.readItem(ITEM_ID)).resolves.toMatchObject({ status: "working_on_it" });
    expect(scripted.requests).toHaveLength(2);
  });

  it("reports an item Monday.com does not have as not performed", async () => {
    const { monday } = setup([{ json: { data: { items: [] }, account_id: 18888528 } }]);

    const error = await capture(monday.readItem(ITEM_ID));

    expect(error.message).toBe(
      `Monday.com has no item ${ITEM_ID} that the user of MONDAY_API_TOKEN can see.`,
    );
    expect(error.outcome).toBe("not_performed");
  });

  it("refuses an id that is not a Monday.com item id before sending anything", async () => {
    const { scripted, monday } = setup([]);

    await expect(monday.readItem("mon-3")).rejects.toThrow(
      "That is not a Monday.com item id. Item ids are numbers, such as 1234567890.",
    );
    expect(scripted.requests).toHaveLength(0);
  });

  it("answers an unmapped status as null, never as one of the three, when nothing is given to update", async () => {
    const { scripted, monday } = setup([{ json: itemsBody([{ id: "status", text: "Stuck" }]) }], minimalConfig);

    await expect(monday.updateItem(ITEM_ID, {})).resolves.toMatchObject({ id: ITEM_ID, status: null });
    expect(scripted.requests).toHaveLength(1);
  });
});

describe("Monday HTTP client failures", () => {
  it("passes on Monday.com's explanation of a refusal and names the token to check", async () => {
    const { scripted, monday } = setup([
      { status: 401, json: { errors: [{ message: "Not Authenticated" }] } },
    ]);

    const error = await capture(monday.createItem(input));

    expect(error.message).toBe(
      "Tracker mirror (Monday.com) request failed (401): Not Authenticated. Check that MONDAY_API_TOKEN is a current Monday.com personal API token.",
    );
    expect(error).toMatchObject({
      name: "MondayClientError",
      service: "monday",
      status: 401,
      outcome: "not_performed",
      retryable: false,
    });
    expect(scripted.requests).toHaveLength(1);
  });

  it("reports a rate limit as not performed, sends the write once and says how long to wait", async () => {
    const { scripted, waits, monday } = setup([
      {
        status: 429,
        headers: { "retry-after": "38" },
        json: graphqlError("Rate Limit Exceeded", "RATE_LIMIT_EXCEEDED", 429),
      },
    ]);

    const error = await capture(monday.createItem(input));

    expect(error.message).toBe(
      "Tracker mirror (Monday.com) request failed (429): Rate Limit Exceeded. Monday.com asks to wait 38 seconds before trying again.",
    );
    expect(error).toMatchObject({
      status: 429,
      outcome: "not_performed",
      code: "RATE_LIMIT_EXCEEDED",
      retryAfterSeconds: 38,
    });
    expect(scripted.requests).toHaveLength(1);
    expect(waits).toEqual([]);
  });

  it("sends a write once and reports a server error as unknown", async () => {
    const { scripted, waits, monday } = setup([
      { status: 503 },
      { json: itemBody("change_multiple_column_values") },
    ]);

    const error = await capture(monday.updateItem(ITEM_ID, { status: "done" }));

    expect(error).toMatchObject({ status: 503, outcome: "unknown" });
    expect(scripted.requests).toHaveLength(1);
    expect(scripted.remaining()).toBe(1);
    expect(waits).toEqual([]);
  });

  it("sends a write once and reports a lost connection as unknown", async () => {
    const { scripted, monday } = setup([new TypeError("fetch failed")]);

    const error = await capture(monday.createItem(input));

    expect(error.message).toBe("Tracker mirror (Monday.com) could not be reached");
    expect(error.outcome).toBe("unknown");
    expect(scripted.requests).toHaveLength(1);
  });

  it("treats a GraphQL error inside a 200 as a refusal and adds a hint for the code", async () => {
    const { scripted, monday } = setup([
      {
        json: {
          data: { create_item: null },
          ...graphqlError("This status label doesn't exist", "ColumnValueException"),
        },
      },
    ]);

    const error = await capture(monday.createItem(input));

    expect(error.message).toBe(
      "Monday.com refused create_item: This status label doesn't exist. Check that the status column has the labels in MONDAY_STATUS_LABEL_TODO, MONDAY_STATUS_LABEL_IN_PROGRESS and MONDAY_STATUS_LABEL_DONE, that MONDAY_DESCRIPTION_COLUMN_ID is a long text column and that MONDAY_ASSIGNEE_COLUMN_ID is a text column.",
    );
    expect(error).toMatchObject({
      status: 200,
      code: "ColumnValueException",
      outcome: "not_performed",
    });
    expect(scripted.requests).toHaveLength(1);
  });

  it("names the board variable when Monday.com cannot find the board", async () => {
    const { monday } = setup([
      { json: graphqlError("Board not found", "InvalidBoardIdException") },
    ]);

    const error = await capture(monday.createItem(input));

    expect(error.message).toBe(
      "Monday.com refused create_item: Board not found. Check MONDAY_BOARD_ID.",
    );
    expect(error.outcome).toBe("not_performed");
  });

  it("reports a GraphQL error that came with the changed item as unknown", async () => {
    const { monday } = setup([
      {
        json: {
          ...itemBody("change_multiple_column_values"),
          errors: [{ message: "Photo unavailable.", extensions: { code: "ASSET_UNAVAILABLE" } }],
        },
      },
    ]);

    const error = await capture(monday.updateItem(ITEM_ID, { status: "done" }));

    expect(error.outcome).toBe("unknown");
    expect(error.code).toBe("ASSET_UNAVAILABLE");
  });

  it("reports an error inside the created item's fields as unknown, even when the item came back null", async () => {
    const { monday } = setup([
      {
        json: {
          data: { create_item: null },
          errors: [
            {
              message: "Internal server error",
              path: ["create_item", "name"],
              extensions: { code: "INTERNAL_SERVER_ERROR" },
            },
          ],
          account_id: 18888528,
        },
      },
    ]);

    const error = await capture(monday.createItem(input));

    expect(error.outcome).toBe("unknown");
    expect(error.code).toBe("INTERNAL_SERVER_ERROR");
  });

  it.each([
    { name: "no data", body: { account_id: 18888528 } },
    { name: "no body", body: undefined },
  ])("reports a 200 with $name after a write as unknown", async ({ body }) => {
    const { monday } = setup([body === undefined ? { status: 200 } : { json: body }]);

    const error = await capture(monday.createItem(input));

    expect(error.message).toBe(
      "Monday.com accepted create_item but its answer could not be read. Check the item in Monday.com before saving again.",
    );
    expect(error.outcome).toBe("unknown");
  });

  it.each([
    { name: "the item", body: { data: { create_item: null } }, what: "the item" },
    {
      name: "the item id",
      body: itemBody("create_item", { id: null }),
      what: "the item id",
    },
    {
      name: "the item name",
      body: itemBody("create_item", { name: 7 }),
      what: "the item name",
    },
    {
      name: "the column values",
      body: itemBody("create_item", { column_values: "status" }),
      what: "readable column values",
    },
    {
      name: "the description column",
      body: itemBody("create_item", {}, [
        { id: "status", text: "Working on it" },
        { id: "text", text: "alice@agency.test" },
      ]),
      what: "the value of column long_text",
    },
  ])("does not guess when a created item lacks $name", async ({ body, what }) => {
    const { monday } = setup([{ json: body }]);

    const error = await capture(monday.createItem(input));

    expect(error.message).toBe(
      `Monday.com carried out create_item but answered without ${what}. Check the item in Monday.com before saving again.`,
    );
    expect(error.outcome).toBe("unknown");
  });

  it("does not guess a status the configured labels do not name, when the status was sent", async () => {
    const { monday } = setup([
      {
        json: itemBody("change_multiple_column_values", {}, [
          { id: "status", text: "Stuck" },
          { id: "long_text", text: "" },
          { id: "text", text: "" },
        ]),
      },
    ]);

    const error = await capture(monday.updateItem(ITEM_ID, { title: "Draft homepage", status: "done" }));

    expect(error.message).toBe(
      `Monday.com saved item ${ITEM_ID}, but its status is not one of the labels in MONDAY_STATUS_LABEL_TODO, MONDAY_STATUS_LABEL_IN_PROGRESS or MONDAY_STATUS_LABEL_DONE.`,
    );
    expect(error.outcome).toBe("unknown");
  });

  it("does not guess a status the configured labels do not name for a created item, which always sends one", async () => {
    const { monday } = setup([
      {
        json: itemBody("create_item", {}, [
          { id: "status", text: "Stuck" },
          { id: "long_text", text: "Scope agreed with the client." },
          { id: "text", text: "alice@agency.test" },
        ]),
      },
    ]);

    const error = await capture(monday.createItem(input));

    expect(error.message).toBe(
      `Monday.com saved item ${ITEM_ID}, but its status is not one of the labels in MONDAY_STATUS_LABEL_TODO, MONDAY_STATUS_LABEL_IN_PROGRESS or MONDAY_STATUS_LABEL_DONE.`,
    );
    expect(error.outcome).toBe("unknown");
  });

  it.each([
    ["a label the configured labels do not name", "Stuck"],
    ["a blank label", null],
  ])("leaves %s as it is when the status was not sent, and answers it as null", async (_label, text) => {
    const { scripted, monday } = setup([
      {
        json: itemBody("change_multiple_column_values", {}, [
          { id: "status", text },
          { id: "long_text", text: "Scope agreed with the client." },
          { id: "text", text: "bob@agency.test" },
        ]),
      },
    ]);

    const item = await monday.updateItem(ITEM_ID, {
      title: "Draft homepage",
      description: "Scope agreed with the client.",
      assignee: "bob@agency.test",
    });

    expect(scripted.requests).toHaveLength(1);
    expect(columnValuesOf(scripted.requests[0])).toEqual({
      long_text: { text: "Scope agreed with the client." },
      text: "bob@agency.test",
      name: "Draft homepage",
    });
    expect(item).toEqual({
      id: ITEM_ID,
      title: "Draft homepage",
      description: "Scope agreed with the client.",
      status: null,
      assignee: "bob@agency.test",
    });
  });
});

describe("Monday HTTP client configuration", () => {
  it.each([
    {
      config: { ...minimalConfig, MONDAY_BOARD_ID: "board-1" },
      message:
        "MONDAY_BOARD_ID is not a Monday.com board id. Use the number after /boards/ in the board's address.",
    },
    {
      config: { ...minimalConfig, MONDAY_STATUS_COLUMN_ID: "Status Column" },
      message:
        "MONDAY_STATUS_COLUMN_ID is not a Monday.com column id. Copy the id from the column's menu on the board, such as status or text_mkq1a2b3.",
    },
    {
      config: { ...minimalConfig, MONDAY_ASSIGNEE_COLUMN_ID: "name" },
      message:
        "MONDAY_ASSIGNEE_COLUMN_ID is not a Monday.com column id. Copy the id from the column's menu on the board, such as status or text_mkq1a2b3.",
    },
    {
      config: { ...minimalConfig, MONDAY_DESCRIPTION_COLUMN_ID: "status" },
      message:
        "MONDAY_STATUS_COLUMN_ID, MONDAY_DESCRIPTION_COLUMN_ID and MONDAY_ASSIGNEE_COLUMN_ID must name different columns.",
    },
    {
      config: { ...minimalConfig, MONDAY_STATUS_LABEL_DONE: "2026" },
      message:
        "MONDAY_STATUS_LABEL_DONE is not a usable Monday.com status label. A label has at most 30 characters and is not only digits.",
    },
    {
      config: { ...minimalConfig, MONDAY_STATUS_LABEL_IN_PROGRESS: "y".repeat(31) },
      message:
        "MONDAY_STATUS_LABEL_IN_PROGRESS is not a usable Monday.com status label. A label has at most 30 characters and is not only digits.",
    },
    {
      config: { ...minimalConfig, MONDAY_STATUS_LABEL_TODO: "done" },
      message:
        "MONDAY_STATUS_LABEL_TODO, MONDAY_STATUS_LABEL_IN_PROGRESS and MONDAY_STATUS_LABEL_DONE must name different labels.",
    },
    {
      config: { ...minimalConfig, MONDAY_API_TOKEN: "test-token\r\nx-injected: 1" },
      message:
        "MONDAY_API_TOKEN contains a line break or another character that cannot be sent in a request header. Paste the token again.",
    },
  ])("names the unusable variable and sends nothing: $message", async ({ config, message }) => {
    const { scripted, monday } = setup([], config);

    const created = await capture(monday.createItem(input));
    const verified = await capture(verifyMondayConnection(config, { fetch: scripted.fetch }));

    expect(created.message).toBe(message);
    expect(verified.message).toBe(message);
    expect(created.outcome).toBe("not_performed");
    expect(scripted.requests).toHaveLength(0);
  });
});

describe("Monday HTTP client credentials", () => {
  it("redacts a token Monday.com echoes back, in every kind of failure", async () => {
    const echo = `Invalid token ${TOKEN}`;
    const { monday } = setup([
      { status: 401, json: { errors: [{ message: echo }] } },
      { json: graphqlError(echo, "UserUnauthorizedException") },
      { status: 500, text: echo },
      new TypeError(echo),
    ]);

    const errors = [
      await capture(monday.createItem(input)),
      await capture(monday.createItem(input)),
      await capture(monday.updateItem(ITEM_ID, { status: "done" })),
      await capture(monday.updateItem(ITEM_ID, { status: "done" })),
    ];

    expect(errors[0]!.message).toContain("Invalid token [redacted]");
    expect(errors[1]!.message).toContain("Invalid token [redacted]");
    for (const error of errors) {
      expect(error.message).not.toContain(TOKEN);
    }
  });
});

describe("verifyMondayConnection", () => {
  // Modelled on the Me, Boards and Columns references.
  const connectionBody = (columns: unknown[] = [
    { id: "status", type: "status" },
    { id: "long_text", type: "long_text" },
    { id: "text", type: "text" },
  ]) => ({
    data: {
      me: { name: "Dana Ops", email: "dana@agency.test" },
      boards: [{ id: BOARD_ID, name: "Client delivery", columns }],
    },
    account_id: 18888528,
  });

  it("makes one read of the token's user and the board, and returns the account", async () => {
    const scripted = createScriptedFetch([{ json: connectionBody() }]);

    await expect(
      verifyMondayConnection(fullConfig, { fetch: scripted.fetch }),
    ).resolves.toEqual({ account: "dana@agency.test on board Client delivery" });

    expect(scripted.requests).toHaveLength(1);
    const [request] = scripted.requests;
    expect(request).toMatchObject({
      url: "https://api.monday.com/v2",
      method: "POST",
      headers: expectedHeaders,
    });
    expect(queryOf(request)).toMatch(/^query Connection/);
    expect(queryOf(request)).not.toContain("mutation");
    expect(variablesOf(request)).toEqual({
      boardId: BOARD_ID,
      columnIds: ["status", "long_text", "text"],
    });
  });

  it("retries the read when Monday.com is briefly unavailable", async () => {
    const scripted = createScriptedFetch([
      { status: 502 },
      new TypeError("fetch failed"),
      { json: connectionBody() },
    ]);

    await expect(
      verifyMondayConnection(fullConfig, {
        fetch: scripted.fetch,
        sleep: async () => undefined,
      }),
    ).resolves.toEqual({ account: "dana@agency.test on board Client delivery" });
    expect(scripted.requests).toHaveLength(3);
  });

  it("reports a failed read as not performed", async () => {
    const scripted = createScriptedFetch([
      new TypeError("fetch failed"),
      new TypeError("fetch failed"),
      new TypeError("fetch failed"),
    ]);

    const error = await capture(
      verifyMondayConnection(fullConfig, {
        fetch: scripted.fetch,
        sleep: async () => undefined,
      }),
    );

    expect(error.outcome).toBe("not_performed");
    expect(scripted.requests).toHaveLength(3);
  });

  it("says when the token's user cannot see the board", async () => {
    const scripted = createScriptedFetch([
      { json: { data: { me: { name: "Dana Ops", email: "dana@agency.test" }, boards: [] } } },
    ]);

    const error = await capture(
      verifyMondayConnection(fullConfig, { fetch: scripted.fetch }),
    );

    expect(error.message).toBe(
      "The user of MONDAY_API_TOKEN cannot see the board in MONDAY_BOARD_ID. Check the board id and that the user is a member of the board.",
    );
  });

  it("checks that each configured column exists and has the type the mirror writes", async () => {
    const missing = createScriptedFetch([
      { json: connectionBody([{ id: "status", type: "status" }, { id: "text", type: "text" }]) },
    ]);
    const wrongType = createScriptedFetch([
      {
        json: connectionBody([
          { id: "status", type: "status" },
          { id: "long_text", type: "long_text" },
          { id: "text", type: "people" },
        ]),
      },
    ]);

    await expect(
      verifyMondayConnection(fullConfig, { fetch: missing.fetch }),
    ).rejects.toThrow(
      "The board in MONDAY_BOARD_ID has no column with the id in MONDAY_DESCRIPTION_COLUMN_ID.",
    );
    await expect(
      verifyMondayConnection(fullConfig, { fetch: wrongType.fetch }),
    ).rejects.toThrow("The column in MONDAY_ASSIGNEE_COLUMN_ID is not a text column.");
  });

  it("reports a GraphQL error on the read as not performed", async () => {
    const scripted = createScriptedFetch([
      {
        json: graphqlError(
          "User unauthorized to perform action",
          "UserUnauthorizedException",
          403,
        ),
      },
    ]);

    const error = await capture(
      verifyMondayConnection(fullConfig, { fetch: scripted.fetch }),
    );

    expect(error.message).toBe(
      "Monday.com refused Connection: User unauthorized to perform action. Check that the user of MONDAY_API_TOKEN is active and can edit the board in MONDAY_BOARD_ID.",
    );
    expect(error.outcome).toBe("not_performed");
  });

  it("does not guess an account Monday.com did not name", async () => {
    const scripted = createScriptedFetch([
      { json: { data: { me: { name: " ", email: "" }, boards: [] } } },
    ]);

    await expect(
      verifyMondayConnection(fullConfig, { fetch: scripted.fetch }),
    ).rejects.toThrow("Monday.com answered Connection without the account of MONDAY_API_TOKEN.");
  });
});

describe("getMondayClient", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it("fails closed and sends nothing while Monday.com is not connected", async () => {
    const scripted = createScriptedFetch([]);
    vi.stubGlobal("fetch", scripted.fetch);
    vi.stubEnv("MONDAY_API_TOKEN", TOKEN);
    vi.stubEnv("MONDAY_BOARD_ID", "");

    const client = getMondayClient();
    const read = client.readItem(ITEM_ID);
    const created = client.createItem(input);
    const updated = client.updateItem(ITEM_ID, { status: "done" });

    expect(getConnectedMondayClient()).toBeNull();
    for (const attempt of [read, created, updated]) {
      await expect(attempt).rejects.toBeInstanceOf(IntegrationNotConfiguredError);
      await expect(attempt).rejects.toMatchObject({
        service: "monday",
        missing: ["MONDAY_BOARD_ID"],
        outcome: "not_performed",
        message:
          "Tracker mirror (Monday.com) is not connected. Set MONDAY_BOARD_ID in the server environment.",
      });
    }
    expect(scripted.requests).toHaveLength(0);
  });

  it("returns the HTTP adapter once the token and board are set", async () => {
    const scripted = createScriptedFetch([{ json: itemBody("create_item", {}, [{ id: "status", text: "Working on it" }]) }]);
    vi.stubGlobal("fetch", scripted.fetch);
    vi.stubEnv("MONDAY_API_TOKEN", TOKEN);
    vi.stubEnv("MONDAY_BOARD_ID", BOARD_ID);
    vi.stubEnv("MONDAY_STATUS_COLUMN_ID", "");
    vi.stubEnv("MONDAY_DESCRIPTION_COLUMN_ID", "");
    vi.stubEnv("MONDAY_ASSIGNEE_COLUMN_ID", "");
    vi.stubEnv("MONDAY_STATUS_LABEL_TODO", "");
    vi.stubEnv("MONDAY_STATUS_LABEL_IN_PROGRESS", "");
    vi.stubEnv("MONDAY_STATUS_LABEL_DONE", "");

    await expect(getMondayClient().createItem(input)).resolves.toMatchObject({
      id: ITEM_ID,
      status: "working_on_it",
    });
    expect(scripted.requests).toHaveLength(1);
    expect(scripted.requests[0]).toMatchObject({
      url: "https://api.monday.com/v2",
      method: "POST",
      headers: expectedHeaders,
    });
  });
});
