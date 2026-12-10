import type { IntegrationValues } from "@/lib/integrations/registry";
import type { Task, TaskStatus } from "@/lib/tasks/schemas";

export type MondayItemStatus = "not_started" | "working_on_it" | "done";

export type MondayOutboundItem = {
  title: string;
  description: string;
  status: MondayItemStatus;
  assignee: string | null;
};

/** The board AgencyOS mirrors to, as the inbound webhook needs it. */
export type MondayBoardMapping = {
  boardId: string;
  statusColumn: string;
  assigneeColumn?: string;
  descriptionColumn?: string;
  labels: Record<MondayItemStatus, string>;
};

/** Which mirrored field a Monday.com webhook event is about. */
export type MondayFieldChange =
  | { field: "status"; label: string | null }
  | { field: "assignee" }
  | { field: "description" }
  | { field: "title" };

// The limits the adapter enforces before it sends anything:
// https://developer.monday.com/api-reference/reference/name#update
export const MONDAY_NAME_MAX_LENGTH = 255;
// https://developer.monday.com/api-reference/reference/long-text#update-value
export const MONDAY_DESCRIPTION_MAX_LENGTH = 2_000;

// A new board's status column and labels; the adapter falls back to the same ones.
const DEFAULT_STATUS_COLUMN = "status";
const DEFAULT_LABELS: Record<MondayItemStatus, string> = {
  not_started: "Not started",
  working_on_it: "Working on it",
  done: "Done",
};

// The item name is the board's first column, with the fixed column id "name".
const NAME_COLUMN = "name";

/** Cuts text to `max` characters (code points), marking the cut with an ellipsis. */
const truncate = (text: string, max: number): string => {
  const characters = [...text];
  return characters.length <= max
    ? text
    : `${characters.slice(0, max - 1).join("")}…`;
};

/** The Task title as Monday.com holds it. AgencyOS keeps the full title. */
export const mirroredTitle = (title: string): string =>
  truncate(title, MONDAY_NAME_MAX_LENGTH);

/** The Task description as Monday.com holds it. AgencyOS keeps the full description. */
export const mirroredDescription = (description: string): string =>
  truncate(description, MONDAY_DESCRIPTION_MAX_LENGTH);

const agencyStatusToMonday = (status: TaskStatus): MondayItemStatus => {
  switch (status) {
    case "todo":
      return "not_started";
    case "in_progress":
      return "working_on_it";
    case "done":
      return "done";
    default: {
      const _exhaustive: never = status;
      return _exhaustive;
    }
  }
};

export const mondayStatusToAgency = (status: MondayItemStatus): TaskStatus => {
  switch (status) {
    case "not_started":
      return "todo";
    case "working_on_it":
      return "in_progress";
    case "done":
      return "done";
    default: {
      const _exhaustive: never = status;
      return _exhaustive;
    }
  }
};

export const mapAgencyTaskToMonday = (task: Task): MondayOutboundItem => ({
  title: mirroredTitle(task.title),
  description: mirroredDescription(task.description),
  status: agencyStatusToMonday(task.status),
  assignee: task.assignee,
});

export const readMondayBoardMapping = (
  config: IntegrationValues<"monday">,
): MondayBoardMapping => ({
  boardId: config.MONDAY_BOARD_ID,
  statusColumn: config.MONDAY_STATUS_COLUMN_ID ?? DEFAULT_STATUS_COLUMN,
  assigneeColumn: config.MONDAY_ASSIGNEE_COLUMN_ID,
  descriptionColumn: config.MONDAY_DESCRIPTION_COLUMN_ID,
  labels: {
    not_started: config.MONDAY_STATUS_LABEL_TODO ?? DEFAULT_LABELS.not_started,
    working_on_it:
      config.MONDAY_STATUS_LABEL_IN_PROGRESS ?? DEFAULT_LABELS.working_on_it,
    done: config.MONDAY_STATUS_LABEL_DONE ?? DEFAULT_LABELS.done,
  },
});

/** The AgencyOS status of a Monday.com status label, matched like the adapter does. */
export const mondayLabelToStatus = (
  label: string | null,
  board: MondayBoardMapping,
): TaskStatus | undefined => {
  const wanted = label?.trim().toLowerCase();
  if (!wanted) return undefined;
  const statuses = Object.keys(board.labels) as MondayItemStatus[];
  const match = statuses.find(
    (status) => board.labels[status].trim().toLowerCase() === wanted,
  );
  return match === undefined ? undefined : mondayStatusToAgency(match);
};

const readStatusLabel = (value: unknown): string | null => {
  if (typeof value !== "object" || value === null) return null;
  const label = (value as { label?: unknown }).label;
  if (typeof label !== "object" || label === null) return null;
  const text = (label as { text?: unknown }).text;
  return typeof text === "string" ? text : null;
};

/**
 * The mirrored field a webhook event changed, or null for an event AgencyOS
 * does not mirror. A column change is `update_column_value`, and a status
 * change carries its label in `value.label.text`:
 * https://developer.monday.com/api-reference/reference/webhooks#sample-payload-for-webhook-events
 * Monday.com does not document the payload of a name change; "update_name" is
 * accepted as its type, and the name itself is read through the API.
 */
export const mondayFieldChange = (
  event: { type: string; columnId?: string; value?: unknown },
  board: MondayBoardMapping,
): MondayFieldChange | null => {
  if (event.type === "update_name") return { field: "title" };
  if (event.type !== "update_column_value" || event.columnId === undefined) {
    return null;
  }
  switch (event.columnId) {
    case board.statusColumn:
      return { field: "status", label: readStatusLabel(event.value) };
    case board.assigneeColumn:
      return { field: "assignee" };
    case board.descriptionColumn:
      return { field: "description" };
    case NAME_COLUMN:
      return { field: "title" };
    default:
      return null;
  }
};
