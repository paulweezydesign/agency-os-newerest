import type {
  IntegrationErrorDetails,
  IntegrationOutcome,
} from "@/lib/integrations/errors";
import {
  integrationRequest,
  readString,
  sanitizeProviderText,
  type IntegrationFetch,
} from "@/lib/integrations/http";
import type { IntegrationValues } from "@/lib/integrations/registry";
import type { MondayItemStatus, MondayOutboundItem } from "./map-task";
import {
  MondayClientError,
  type MondayClient,
  type MondayItem,
  type MondayItemSnapshot,
} from "./monday-client";

export type MondayHttpClientDeps = {
  fetch?: IntegrationFetch;
  sleep?: (ms: number) => Promise<void>;
};

type MondayConfig = IntegrationValues<"monday">;

type Data = Record<string, unknown>;

type Operation = {
  name: string;
  kind: "query" | "mutation";
  document: string;
  variables: Record<string, unknown>;
};

type GraphQLFailure = {
  explanation?: string;
  code?: string;
};

type LabelVariable =
  | "MONDAY_STATUS_LABEL_TODO"
  | "MONDAY_STATUS_LABEL_IN_PROGRESS"
  | "MONDAY_STATUS_LABEL_DONE";

type ColumnVariable =
  | "MONDAY_STATUS_COLUMN_ID"
  | "MONDAY_DESCRIPTION_COLUMN_ID"
  | "MONDAY_ASSIGNEE_COLUMN_ID";

/** The board AgencyOS mirrors to, read and checked from the configuration. */
type Board = {
  token: string;
  boardId: string;
  statusColumn: string;
  descriptionColumn?: string;
  assigneeColumn?: string;
  labels: Record<MondayItemStatus, string>;
};

// https://developer.monday.com/api-reference/docs/authentication#making-requests-with-your-token
const MONDAY_API_URL = "https://api.monday.com/v2";

// Every request names the version it was built against:
// https://developer.monday.com/api-reference/docs/api-versioning#api-version-is-required
const MONDAY_API_VERSION = "2026-10";

// A header field value (RFC 9110). fetch throws on a line break, and its error quotes the value.
const HEADER_VALUE = /^[\t\x20-\x7e\x80-\xff]+$/;

// Board and item ids are numbers, such as 1234567890.
const NUMERIC_ID = /^[1-9][0-9]{0,19}$/;

// Column ids are lower-case letters, digits and underscores, such as status or text_mkq1a2b3.
const COLUMN_ID = /^[a-z0-9_]{1,64}$/;

// Monday's error codes are words such as ColumnValueException or COMPLEXITY_BUDGET_EXHAUSTED.
const ERROR_CODE = /^[A-Za-z0-9_]{1,64}$/;

// "The name must be between 1 and 255 characters":
// https://developer.monday.com/api-reference/reference/name#update
const MAX_NAME_LENGTH = 255;

// "The column accepts up to 2,000 characters":
// https://developer.monday.com/api-reference/reference/long-text#update-value
const MAX_DESCRIPTION_LENGTH = 2_000;

// "The label's display text (max 30 characters)":
// https://developer.monday.com/api-reference/reference/status#label-input-fields-createstatuslabelinput
const MAX_LABEL_LENGTH = 30;

// The labels and column id of a new board's default status column.
const DEFAULT_STATUS_COLUMN = "status";

const LABELS: readonly {
  status: MondayItemStatus;
  variable: LabelVariable;
  fallback: string;
}[] = [
  { status: "not_started", variable: "MONDAY_STATUS_LABEL_TODO", fallback: "Not started" },
  { status: "working_on_it", variable: "MONDAY_STATUS_LABEL_IN_PROGRESS", fallback: "Working on it" },
  { status: "done", variable: "MONDAY_STATUS_LABEL_DONE", fallback: "Done" },
];

const COLUMN_TYPES: Record<ColumnVariable, { type: string; label: string }> = {
  MONDAY_STATUS_COLUMN_ID: { type: "status", label: "status" },
  MONDAY_DESCRIPTION_COLUMN_ID: { type: "long_text", label: "long text" },
  MONDAY_ASSIGNEE_COLUMN_ID: { type: "text", label: "text" },
};

const ITEM_FIELDS = `
    id
    name
    column_values(ids: $columnIds) {
      id
      text
    }`;

const CREATE_ITEM_MUTATION = `mutation CreateItem($boardId: ID!, $itemName: String!, $columnValues: JSON!, $columnIds: [String!]) {
  create_item(board_id: $boardId, item_name: $itemName, column_values: $columnValues) {${ITEM_FIELDS}
  }
}`;

const CHANGE_ITEM_MUTATION = `mutation ChangeItem($boardId: ID!, $itemId: ID!, $columnValues: JSON!, $columnIds: [String!]) {
  change_multiple_column_values(board_id: $boardId, item_id: $itemId, column_values: $columnValues) {${ITEM_FIELDS}
  }
}`;

const ITEM_QUERY = `query Item($itemId: ID!, $columnIds: [String!]) {
  items(ids: [$itemId]) {${ITEM_FIELDS}
  }
}`;

const CONNECTION_QUERY = `query Connection($boardId: ID!, $columnIds: [String!]) {
  me {
    name
    email
  }
  boards(ids: [$boardId]) {
    id
    name
    columns(ids: $columnIds) {
      id
      type
    }
  }
}`;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

// Provider text may already end a sentence, or end in the ellipsis of a cut-off explanation.
const sentence = (text: string): string =>
  /[.!?…]$/.test(text) ? text : `${text}.`;

const characters = (text: string): number => [...text].length;

const configError = (message: string): MondayClientError =>
  new MondayClientError(message);

const readColumn = (
  config: MondayConfig,
  variable: ColumnVariable,
): string | undefined => {
  const column = config[variable];
  if (column === undefined) return undefined;
  if (!COLUMN_ID.test(column) || column === "name") {
    throw configError(
      `${variable} is not a Monday.com column id. Copy the id from the column's menu on the board, such as status or text_mkq1a2b3.`,
    );
  }
  return column;
};

const readLabel = (
  config: MondayConfig,
  variable: LabelVariable,
  fallback: string,
): string => {
  const label = config[variable] ?? fallback;
  // A label made only of digits is read as a label index:
  // https://developer.monday.com/api-reference/reference/status#update-value
  if (characters(label) > MAX_LABEL_LENGTH || /^[0-9]+$/.test(label)) {
    throw configError(
      `${variable} is not a usable Monday.com status label. A label has at most ${MAX_LABEL_LENGTH} characters and is not only digits.`,
    );
  }
  return label;
};

/** Checks every value before anything is sent, so a bad one never reaches Monday. */
const readBoard = (config: MondayConfig): Board => {
  const token = config.MONDAY_API_TOKEN;
  if (!HEADER_VALUE.test(token)) {
    throw configError(
      "MONDAY_API_TOKEN contains a line break or another character that cannot be sent in a request header. Paste the token again.",
    );
  }
  if (!NUMERIC_ID.test(config.MONDAY_BOARD_ID)) {
    throw configError(
      "MONDAY_BOARD_ID is not a Monday.com board id. Use the number after /boards/ in the board's address.",
    );
  }

  const statusColumn =
    readColumn(config, "MONDAY_STATUS_COLUMN_ID") ?? DEFAULT_STATUS_COLUMN;
  const descriptionColumn = readColumn(config, "MONDAY_DESCRIPTION_COLUMN_ID");
  const assigneeColumn = readColumn(config, "MONDAY_ASSIGNEE_COLUMN_ID");
  const columns = [statusColumn, descriptionColumn, assigneeColumn].filter(
    (column) => column !== undefined,
  );
  if (new Set(columns).size !== columns.length) {
    throw configError(
      "MONDAY_STATUS_COLUMN_ID, MONDAY_DESCRIPTION_COLUMN_ID and MONDAY_ASSIGNEE_COLUMN_ID must name different columns.",
    );
  }

  const labels = Object.fromEntries(
    LABELS.map(({ status, variable, fallback }) => [
      status,
      readLabel(config, variable, fallback),
    ]),
  ) as Record<MondayItemStatus, string>;
  const distinct = new Set(
    Object.values(labels).map((label) => label.toLowerCase()),
  );
  if (distinct.size !== LABELS.length) {
    throw configError(
      "MONDAY_STATUS_LABEL_TODO, MONDAY_STATUS_LABEL_IN_PROGRESS and MONDAY_STATUS_LABEL_DONE must name different labels.",
    );
  }

  return {
    token,
    boardId: config.MONDAY_BOARD_ID,
    statusColumn,
    descriptionColumn,
    assigneeColumn,
    labels,
  };
};

const columnIdsOf = (board: Board): string[] =>
  [board.statusColumn, board.descriptionColumn, board.assigneeColumn].filter(
    (column) => column !== undefined,
  );

/**
 * Monday's errors follow the GraphQL format: an `errors` array whose items
 * carry `message` and `extensions.code`, in a 200 for application-level
 * errors and with another status for transport-level ones:
 * https://developer.monday.com/api-reference/docs/error-handling#error-format
 */
const firstFailure = (json: unknown): GraphQLFailure | undefined => {
  if (!isRecord(json) || !Array.isArray(json.errors)) return undefined;
  const [first] = json.errors as unknown[];
  if (first === undefined) return undefined;
  const code = readString(first, "extensions", "code");
  return {
    explanation: readString(first, "message")?.trim() || undefined,
    code: code !== undefined && ERROR_CODE.test(code) ? code : undefined,
  };
};

/**
 * Whether an error's `path` points below the operation's root field, such as
 * ["create_item", "column_values", 0, "text"]. Such a field is only resolved
 * after the mutation has run, and a failure in a non-null field can still
 * null the whole result.
 */
const failedInsideResult = (json: unknown): boolean =>
  isRecord(json) &&
  Array.isArray(json.errors) &&
  json.errors.some(
    (error: unknown) =>
      isRecord(error) && Array.isArray(error.path) && error.path.length > 1,
  );

// https://developer.monday.com/api-reference/docs/error-handling#errors-by-status-code
const hintFor = (
  code: string | undefined,
  status: number | undefined,
): string | undefined => {
  if (status === 401) {
    return "Check that MONDAY_API_TOKEN is a current Monday.com personal API token.";
  }
  if (
    status === 403 ||
    code === "UserUnauthorizedException" ||
    code === "USER_ACCESS_DENIED"
  ) {
    return "Check that the user of MONDAY_API_TOKEN is active and can edit the board in MONDAY_BOARD_ID.";
  }
  switch (code) {
    case "InvalidBoardIdException":
      return "Check MONDAY_BOARD_ID.";
    case "InvalidColumnIdException":
      return "Check MONDAY_STATUS_COLUMN_ID, MONDAY_DESCRIPTION_COLUMN_ID and MONDAY_ASSIGNEE_COLUMN_ID.";
    case "ColumnValueException":
      return "Check that the status column has the labels in MONDAY_STATUS_LABEL_TODO, MONDAY_STATUS_LABEL_IN_PROGRESS and MONDAY_STATUS_LABEL_DONE, that MONDAY_DESCRIPTION_COLUMN_ID is a long text column and that MONDAY_ASSIGNEE_COLUMN_ID is a text column.";
    default:
      return undefined;
  }
};

const withHint = (message: string, hint: string | undefined): string =>
  hint === undefined ? message : `${sentence(message)} ${hint}`;

/**
 * Sends one GraphQL operation and returns its `data`. A query only reads, so
 * it is retried and never reported as something Monday may have done. A
 * mutation is sent once: Monday's Idempotency-Key does not make a retry safe
 * after a 5xx, because "any other status frees the key, so a retry with the
 * same key runs again" (https://developer.monday.com/api-reference/docs/idempotency).
 */
const mondayRequest = async (
  board: Board,
  deps: MondayHttpClientDeps,
  operation: Operation,
): Promise<Data> => {
  const isQuery = operation.kind === "query";
  // describeFailure runs just before createError for every HTTP failure, so
  // this holds the GraphQL error of the attempt being reported.
  let failed: GraphQLFailure | undefined;

  const response = await integrationRequest({
    service: "monday",
    method: "POST",
    url: MONDAY_API_URL,
    // The personal token travels in Authorization without a Bearer prefix:
    // https://developer.monday.com/api-reference/docs/authentication#making-requests-with-your-token
    headers: {
      authorization: board.token,
      "content-type": "application/json",
      "api-version": MONDAY_API_VERSION,
    },
    // https://developer.monday.com/api-reference/docs/introduction-to-graphql#variables
    body: JSON.stringify({
      query: operation.document,
      variables: operation.variables,
    }),
    retry: isQuery ? "safe" : "never",
    secrets: [board.token],
    describeFailure: (failure) => {
      failed = firstFailure(failure.json);
      return failed?.explanation;
    },
    createError: (message: string, details: IntegrationErrorDetails) => {
      const failure = details.status === undefined ? undefined : failed;
      // https://developer.monday.com/api-reference/docs/rate-limits#minute-limit
      const waited =
        details.status === 429 && details.retryAfterSeconds !== undefined
          ? `${sentence(message)} Monday.com asks to wait ${details.retryAfterSeconds} seconds before trying again.`
          : message;
      return new MondayClientError(
        withHint(waited, hintFor(failure?.code, details.status)),
        {
          ...details,
          code: failure?.code,
          outcome: isQuery ? "not_performed" : details.outcome,
        },
      );
    },
    fetch: deps.fetch,
    sleep: deps.sleep,
  });

  const failure = firstFailure(response.json);
  const data =
    isRecord(response.json) && isRecord(response.json.data)
      ? response.json.data
      : undefined;

  if (failure !== undefined) {
    // "Requests will return partial data", so a mutation that still returned
    // its item, or failed on a field inside its result, may have been carried out.
    const reached =
      !isQuery &&
      ((data !== undefined &&
        Object.values(data).some((value) => value !== null)) ||
        failedInsideResult(response.json));
    throw new MondayClientError(
      withHint(
        sanitizeProviderText(
          `Monday.com refused ${operation.name}: ${failure.explanation ?? "no explanation given"}`,
          [board.token],
        ),
        hintFor(failure.code, undefined),
      ),
      {
        status: response.status,
        code: failure.code,
        outcome: reached ? "unknown" : "not_performed",
        retryable: failure.code === "API_TEMPORARILY_BLOCKED",
      },
    );
  }

  if (data === undefined) {
    throw new MondayClientError(
      isQuery
        ? `Monday.com answered ${operation.name} without a result.`
        : `Monday.com accepted ${operation.name} but its answer could not be read. Check the item in Monday.com before saving again.`,
      {
        status: response.status,
        outcome: isQuery ? "not_performed" : "unknown",
      },
    );
  }
  return data;
};

/** Reads `column_values { id text }` into a map; `text` is null for an empty column. */
const readColumnTexts = (
  value: unknown,
): Map<string, string | null> | undefined => {
  if (!Array.isArray(value)) return undefined;
  const texts = new Map<string, string | null>();
  for (const entry of value) {
    const id = readString(entry, "id");
    const text = isRecord(entry) ? entry.text : undefined;
    if (!id || (typeof text !== "string" && text !== null)) return undefined;
    texts.set(id, text);
  }
  return texts;
};

/**
 * Reads an item Monday returned. After a mutation Monday has already acted,
 * so anything missing is reported as `unknown`. The status is null when its
 * label is blank or is not one of the three configured labels.
 */
const toMondayItemSnapshot = (
  value: unknown,
  board: Board,
  operation: string,
  outcome: IntegrationOutcome,
): MondayItemSnapshot => {
  const fail = (what: string) =>
    new MondayClientError(
      outcome === "unknown"
        ? `Monday.com carried out ${operation} but answered without ${what}. Check the item in Monday.com before saving again.`
        : `Monday.com answered ${operation} without ${what}.`,
      { outcome },
    );

  if (!isRecord(value)) throw fail("the item");
  const id = readString(value, "id");
  const title = readString(value, "name");
  const texts = readColumnTexts(value.column_values);
  if (!id || !NUMERIC_ID.test(id)) throw fail("the item id");
  if (title === undefined) throw fail("the item name");
  if (texts === undefined) throw fail("readable column values");

  const textOf = (column: string): string | null => {
    const text = texts.get(column);
    if (text === undefined) throw fail(`the value of column ${column}`);
    return text;
  };

  const statusLabel = textOf(board.statusColumn);
  const label = statusLabel?.trim().toLowerCase();
  const status =
    LABELS.find(({ status: candidate }) => board.labels[candidate].toLowerCase() === label)
      ?.status ?? null;

  const description =
    board.descriptionColumn === undefined
      ? ""
      : (textOf(board.descriptionColumn) ?? "");
  const assignee =
    board.assigneeColumn === undefined
      ? null
      : textOf(board.assigneeColumn)?.trim() || null;

  return { id, title, description, status, statusLabel, assignee };
};

/**
 * An item AgencyOS just wrote or must write over. When `statusSent`, the item
 * holds one of the three labels, or Monday.com did not take the label sent,
 * which is an error. Otherwise the status column was left as it is, and a
 * label AgencyOS does not map (such as Stuck, or blank) is answered as null.
 */
const toMondayItem = (
  value: unknown,
  board: Board,
  operation: string,
  outcome: IntegrationOutcome,
  statusSent: boolean,
): MondayItem => {
  const { id, title, description, status, assignee } = toMondayItemSnapshot(
    value,
    board,
    operation,
    outcome,
  );
  if (status === null && statusSent) {
    throw new MondayClientError(
      `Monday.com ${outcome === "unknown" ? "saved" : "holds"} item ${id}, but its status is not one of the labels in MONDAY_STATUS_LABEL_TODO, MONDAY_STATUS_LABEL_IN_PROGRESS or MONDAY_STATUS_LABEL_DONE.`,
      { outcome },
    );
  }
  return { id, title, description, status, assignee };
};

const requireItemId = (id: string): string => {
  if (!NUMERIC_ID.test(id)) {
    throw new MondayClientError(
      "That is not a Monday.com item id. Item ids are numbers, such as 1234567890.",
    );
  }
  return id;
};

/** Reads one item; the query changes nothing, so it is retried. */
const queryItem = async (
  board: Board,
  deps: MondayHttpClientDeps,
  id: string,
): Promise<unknown> => {
  // https://developer.monday.com/api-reference/reference/items#get-items
  const data = await mondayRequest(board, deps, {
    name: "items",
    kind: "query",
    document: ITEM_QUERY,
    variables: { itemId: id, columnIds: columnIdsOf(board) },
  });
  if (!Array.isArray(data.items)) {
    throw new MondayClientError("Monday.com answered items without a list of items.");
  }
  if (data.items.length === 0) {
    throw new MondayClientError(
      `Monday.com has no item ${id} that the user of MONDAY_API_TOKEN can see.`,
    );
  }
  return data.items[0];
};

const requireName = (title: string): string => {
  if (title.trim().length === 0) {
    throw new MondayClientError("A Monday.com item needs a name.");
  }
  if (characters(title) > MAX_NAME_LENGTH) {
    throw new MondayClientError(
      `A Monday.com item name has at most ${MAX_NAME_LENGTH} characters. Shorten the task title.`,
    );
  }
  return title;
};

/**
 * The `column_values` to send, keyed by column id, for the fields given.
 * Formats: https://developer.monday.com/api-reference/reference/status#update-value,
 * https://developer.monday.com/api-reference/reference/long-text#update-value and
 * https://developer.monday.com/api-reference/reference/text#update-value
 */
const columnValuesFor = (
  board: Board,
  input: Partial<MondayOutboundItem>,
): Record<string, unknown> => {
  const values: Record<string, unknown> = {};

  if (input.status !== undefined) {
    const label = LABELS.find(({ status }) => status === input.status);
    if (label === undefined) {
      throw new MondayClientError("That is not a status AgencyOS mirrors to Monday.com.");
    }
    values[board.statusColumn] = { label: board.labels[label.status] };
  }

  if (input.description !== undefined && board.descriptionColumn !== undefined) {
    if (characters(input.description) > MAX_DESCRIPTION_LENGTH) {
      throw new MondayClientError(
        `A Monday.com long text column holds at most ${MAX_DESCRIPTION_LENGTH} characters. Shorten the task description.`,
      );
    }
    // null clears the column.
    values[board.descriptionColumn] =
      input.description.trim().length === 0 ? null : { text: input.description };
  }

  if (input.assignee !== undefined && board.assigneeColumn !== undefined) {
    values[board.assigneeColumn] = input.assignee?.trim() ? input.assignee : null;
  }

  return values;
};

export const createMondayHttpClient = (
  config: MondayConfig,
  deps: MondayHttpClientDeps = {},
): MondayClient => ({
  readItem: async (id) => {
    const board = readBoard(config);
    const item = await queryItem(board, deps, requireItemId(id));
    return toMondayItemSnapshot(item, board, "items", "not_performed");
  },

  createItem: async (input) => {
    const board = readBoard(config);
    const itemName = requireName(input.title);
    // A new item starts empty, and null (clear) is only documented for
    // change_multiple_column_values, so it is left out here.
    const columnValues = Object.fromEntries(
      Object.entries(columnValuesFor(board, input)).filter(
        ([, value]) => value !== null,
      ),
    );

    // Not idempotent, so integrationRequest sends it once.
    // https://developer.monday.com/api-reference/reference/items#create-item
    const data = await mondayRequest(board, deps, {
      name: "create_item",
      kind: "mutation",
      document: CREATE_ITEM_MUTATION,
      variables: {
        boardId: board.boardId,
        itemName,
        columnValues: JSON.stringify(columnValues),
        columnIds: columnIdsOf(board),
      },
    });
    return toMondayItem(data.create_item, board, "create_item", "unknown", true);
  },

  updateItem: async (id, input) => {
    const board = readBoard(config);
    requireItemId(id);
    const statusSent = input.status !== undefined;
    const columnValues = columnValuesFor(board, input);
    if (input.title !== undefined) {
      // The name column takes a plain string under the key "name":
      // https://developer.monday.com/api-reference/reference/name#update
      columnValues.name = requireName(input.title);
    }

    if (Object.keys(columnValues).length === 0) {
      // Nothing to change, so read the item instead of sending an empty update.
      return toMondayItem(await queryItem(board, deps, id), board, "items", "not_performed", statusSent);
    }

    // Columns left out keep their values. Not idempotent, so integrationRequest sends it once.
    // https://developer.monday.com/api-reference/reference/columns#change-multiple-column-values
    const data = await mondayRequest(board, deps, {
      name: "change_multiple_column_values",
      kind: "mutation",
      document: CHANGE_ITEM_MUTATION,
      variables: {
        boardId: board.boardId,
        itemId: id,
        columnValues: JSON.stringify(columnValues),
        columnIds: columnIdsOf(board),
      },
    });
    return toMondayItem(
      data.change_multiple_column_values,
      board,
      "change_multiple_column_values",
      "unknown",
      statusSent,
    );
  },
});

/**
 * Reads who the token belongs to and checks the board and its columns.
 * Creates, changes and bills nothing.
 */
export const verifyMondayConnection = async (
  config: MondayConfig,
  deps: MondayHttpClientDeps = {},
): Promise<{ account: string }> => {
  const board = readBoard(config);
  const operation = "Connection";
  const unreadable = (what: string) =>
    new MondayClientError(`Monday.com answered ${operation} without ${what}.`);

  // https://developer.monday.com/api-reference/reference/me#get-me and
  // https://developer.monday.com/api-reference/reference/columns#get-columns
  const data = await mondayRequest(board, deps, {
    name: operation,
    kind: "query",
    document: CONNECTION_QUERY,
    variables: { boardId: board.boardId, columnIds: columnIdsOf(board) },
  });

  const user =
    readString(data.me, "email")?.trim() || readString(data.me, "name")?.trim();
  if (!user) throw unreadable("the account of MONDAY_API_TOKEN");
  if (!Array.isArray(data.boards)) throw unreadable("a list of boards");
  const [found] = data.boards as unknown[];
  if (found === undefined) {
    throw new MondayClientError(
      "The user of MONDAY_API_TOKEN cannot see the board in MONDAY_BOARD_ID. Check the board id and that the user is a member of the board.",
    );
  }
  const boardName = readString(found, "name")?.trim();
  const columns = isRecord(found) ? found.columns : undefined;
  if (!boardName) throw unreadable("the board name");
  if (!Array.isArray(columns)) throw unreadable("the board's columns");

  const types = new Map<string, string>();
  for (const column of columns) {
    const id = readString(column, "id");
    const type = readString(column, "type");
    if (!id || type === undefined) throw unreadable("a readable column");
    types.set(id, type);
  }

  const configured: [ColumnVariable, string | undefined][] = [
    ["MONDAY_STATUS_COLUMN_ID", board.statusColumn],
    ["MONDAY_DESCRIPTION_COLUMN_ID", board.descriptionColumn],
    ["MONDAY_ASSIGNEE_COLUMN_ID", board.assigneeColumn],
  ];
  for (const [variable, column] of configured) {
    if (column === undefined) continue;
    const expected = COLUMN_TYPES[variable];
    const type = types.get(column);
    if (type === undefined) {
      throw new MondayClientError(
        `The board in MONDAY_BOARD_ID has no column with the id in ${variable}.`,
      );
    }
    if (type !== expected.type) {
      throw new MondayClientError(
        `The column in ${variable} is not a ${expected.label} column.`,
      );
    }
  }

  return {
    account: sanitizeProviderText(`${user} on board ${boardName}`, [board.token]),
  };
};
