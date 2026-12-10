import { createHmac } from "node:crypto";
import { readMondayBoardMapping } from "../map-task";

/**
 * Test-only. Monday.com board webhook deliveries shaped like the documented
 * samples, with the Authorization JWT a webhook created with a monday app
 * token carries:
 * https://developer.monday.com/api-reference/reference/webhooks#sample-payload-for-webhook-events
 * https://developer.monday.com/apps/docs/authorization-header
 */

export const SIGNING_SECRET = "test-monday-signing-secret";
export const ENDPOINT = "https://agencyos.test/api/webhooks/monday";
export const NOW = Date.parse("2026-12-10T12:00:00.000Z");

export const BOARD_ID = "1771812698";
export const ITEM_ID = "1772099344";
export const TRIGGER_UUID = "504b2eb76c80f672a18f892c0f700e41";

export const BOARD = readMondayBoardMapping({
  MONDAY_API_TOKEN: "test-token",
  MONDAY_BOARD_ID: BOARD_ID,
  MONDAY_ASSIGNEE_COLUMN_ID: "text",
  MONDAY_DESCRIPTION_COLUMN_ID: "long_text",
});

const base64url = (value: unknown): string =>
  Buffer.from(JSON.stringify(value)).toString("base64url");

const nowSeconds = Math.floor(NOW / 1000);

export const signMondayToken = (
  claims: Record<string, unknown> = {},
  {
    secret = SIGNING_SECRET,
    header = { alg: "HS256", typ: "JWT" },
  }: { secret?: string; header?: Record<string, unknown> } = {},
): string => {
  const payload = {
    accountId: 1825528,
    userId: 9603417,
    aud: ENDPOINT,
    exp: nowSeconds + 300,
    shortLivedToken: "test-short-lived-token",
    iat: nowSeconds,
    ...claims,
  };
  const unsigned = `${base64url(header)}.${base64url(payload)}`;
  return `${unsigned}.${createHmac("sha256", secret).update(unsigned).digest("base64url")}`;
};

type EventOptions = {
  itemId?: string;
  boardId?: string;
  triggerUuid?: string;
};

const statusLabel = (text: string, index: number) => ({
  label: {
    index,
    text,
    style: { color: "#fdab3d", border: "#e99729", var_name: "orange" },
  },
  post_id: null,
});

/** A change to the status column, as in the "status_column_change" sample. */
export const statusChangeEvent = ({
  label = "Working on it",
  previousLabel = "Not started",
  itemId = ITEM_ID,
  boardId = BOARD_ID,
  triggerUuid = TRIGGER_UUID,
}: EventOptions & { label?: string; previousLabel?: string } = {}) => ({
  event: {
    userId: 9603417,
    originalTriggerUuid: null,
    boardId: Number(boardId),
    groupId: "topics",
    pulseId: Number(itemId),
    pulseName: "Draft homepage",
    columnId: "status",
    columnType: "color",
    columnTitle: "Status",
    value: statusLabel(label, 0),
    previousValue: statusLabel(previousLabel, 5),
    changedAt: 1765367998.473193,
    isTopGroup: true,
    app: "monday",
    type: "update_column_value",
    triggerTime: "2026-12-10T11:59:58.022Z",
    subscriptionId: 73761176,
    triggerUuid,
  },
});

/**
 * A change to another column, as in the "change_column_value" sample.
 * Monday.com does not document the value of a text or long text change, and
 * AgencyOS never reads it: the value here differs from the item on purpose.
 */
export const columnChangeEvent = ({
  columnId,
  columnType,
  itemId = ITEM_ID,
  boardId = BOARD_ID,
  triggerUuid = "645fc8d8709d35718f1ae00ceded91e9",
}: EventOptions & { columnId: string; columnType: string }) => ({
  event: {
    userId: 9603417,
    originalTriggerUuid: null,
    boardId: Number(boardId),
    groupId: "topics",
    pulseId: Number(itemId),
    pulseName: "Draft homepage",
    columnId,
    columnType,
    columnTitle: columnId,
    value: { value: "not read by AgencyOS" },
    previousValue: null,
    changedAt: 1765367998.9457765,
    isTopGroup: true,
    app: "monday",
    type: "update_column_value",
    triggerTime: "2026-12-10T11:59:58.429Z",
    subscriptionId: 73760484,
    triggerUuid,
  },
});

/** A new item, as in the "create_item" sample. */
export const createItemEvent = () => ({
  event: {
    userId: 9603417,
    originalTriggerUuid: null,
    boardId: Number(BOARD_ID),
    pulseId: Number(ITEM_ID),
    pulseName: "Create_item webhook",
    groupId: "topics",
    groupName: "Group Title",
    groupColor: "#579bfc",
    isTopGroup: true,
    columnValues: {},
    app: "monday",
    type: "create_pulse",
    triggerTime: "2026-12-10T11:59:58.210Z",
    subscriptionId: 73759690,
    triggerUuid: "b5ed2e17c530f43668de130142445cba",
  },
});

export const encodeBody = (payload: unknown): Uint8Array =>
  new TextEncoder().encode(JSON.stringify(payload));

export const signedDelivery = (payload: unknown, token = signMondayToken()) => ({
  rawBody: encodeBody(payload),
  authorization: token,
});
