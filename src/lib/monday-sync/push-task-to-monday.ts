import { randomUUID } from "node:crypto";
import { findIntegrationError } from "@/lib/integrations/errors";
import type { Task } from "@/lib/tasks/schemas";
import {
  TRACKER_LINK_CLAIM_TTL_MS,
  type TaskRepository,
} from "@/lib/tasks/task-repository";
import { mapAgencyTaskToMonday, type MondayOutboundItem } from "./map-task";
import {
  MondayClientError,
  type MondayClient,
  type MondayItem,
} from "./monday-client";
import type { SyncLogRepository } from "./sync-log-repository";
import type { SyncLogCreateInput } from "./sync-log-schemas";

export type SyncTaskToMondayDeps = {
  tasks: TaskRepository;
  syncLogs: SyncLogRepository;
  /**
   * Null while Monday.com is not connected. Called once per Task save, so a
   * change to the configuration applies to the next save.
   */
  getMonday: () => MondayClient | null;
};

export type MondaySyncResult =
  /** Monday.com is not connected: nothing was mirrored and nothing was logged. */
  | { status: "skipped"; task: Task }
  | { status: "synced"; task: Task; mondayItemId: string }
  /**
   * Another save of this Task is creating its item. That save mirrors the
   * Task as stored once it has linked the item, this change included.
   */
  | { status: "superseded"; task: Task }
  /** The failure is in the sync log. */
  | { status: "failed"; task: Task };

// Monday item ids are numbers, such as 1234567890. Any other value was saved
// by the in-memory stand-in, links to no item, and is replaced by a new item.
const MONDAY_ITEM_ID = /^[1-9][0-9]{0,19}$/;

// https://developer.monday.com/api-reference/docs/error-handling#errors-with-200-status-codes
const ITEM_NOT_FOUND = "ResourceNotFoundException";

const linkedItemId = (task: Task): string | null =>
  task.mondayItemId !== null && MONDAY_ITEM_ID.test(task.mondayItemId)
    ? task.mondayItemId
    : null;

/** A lost sync log entry must not fail the Task save that it describes. */
const record = async (
  syncLogs: SyncLogRepository,
  entry: SyncLogCreateInput,
): Promise<void> => {
  try {
    await syncLogs.append(entry);
  } catch (error) {
    // Only the class: a database error message can carry a connection string.
    console.error(
      `[monday-sync] could not record the ${entry.outcome} sync log entry: ${
        error instanceof Error ? error.name : "unknown error"
      }`,
    );
  }
};

const failureDetails = (error: unknown) => {
  const integrationError = findIntegrationError(error);
  if (integrationError === null) {
    return { error: error instanceof Error ? error.name : "unknown error" };
  }
  return {
    outcome: integrationError.outcome,
    ...(integrationError.status === undefined
      ? {}
      : { status: integrationError.status }),
    ...(integrationError instanceof MondayClientError && integrationError.code
      ? { code: integrationError.code }
      : {}),
  };
};

const failureMessage = (error: unknown): string =>
  findIntegrationError(error)?.message ?? "an unexpected error stopped the sync.";

/** Monday.com refused the update because the item no longer exists, so nothing changed there. */
const isDeletedItem = (error: unknown): boolean => {
  const integrationError = findIntegrationError(error);
  return (
    integrationError instanceof MondayClientError &&
    integrationError.code === ITEM_NOT_FOUND &&
    integrationError.outcome === "not_performed"
  );
};

/** Only a failure Monday.com reports as not carried out leaves no item behind. */
const mayHaveCreated = (error: unknown): boolean =>
  findIntegrationError(error)?.outcome !== "not_performed";

/**
 * Why a create failed, for the sync log. When the item may exist anyway, the
 * claim on the Task is kept until it expires, and the first save after that
 * creates another item, so the entry says so.
 */
const createFailureMessage = (prefix: string, error: unknown): string => {
  const reason = failureMessage(error);
  if (!mayHaveCreated(error)) return `${prefix}: ${reason}`;
  const sentence = /[.!?]$/.test(reason) ? reason : `${reason}.`;
  const minutes = TRACKER_LINK_CLAIM_TTL_MS / 60_000;
  return `${prefix}: ${sentence} The item may already exist in Monday.com. If it does, delete it there, because AgencyOS creates another item on the first save of this Task more than ${minutes} minutes after this attempt.`;
};

const sameItem = (left: MondayOutboundItem, right: MondayOutboundItem): boolean =>
  left.title === right.title &&
  left.description === right.description &&
  left.status === right.status &&
  left.assignee === right.assignee;

type Entry = Omit<SyncLogCreateInput, "tenantId" | "taskId" | "direction">;

/**
 * Mirrors a saved Task's status and assignee (and its AgencyOS-owned title and
 * description, shortened to Monday.com's limits) to Monday.com. Never throws:
 * a Monday.com failure is written to the sync log with outcome `error` and the
 * Task comes back as it was saved. The adapter sends each write once, so
 * nothing here retries. An item is only created under a claim on the Task, so
 * two saves racing cannot both create one.
 */
export const syncTaskToMonday = (deps: SyncTaskToMondayDeps) => {
  const sync = async (task: Task): Promise<MondaySyncResult> => {
    const base = { tenantId: task.tenantId, taskId: task.id, direction: "outbound" as const };
    const log = (entry: Entry) => record(deps.syncLogs, { ...base, ...entry });
    const mapped = mapAgencyTaskToMonday(task);
    const itemId = linkedItemId(task);

    let monday: MondayClient | null;
    try {
      monday = deps.getMonday();
    } catch (error) {
      await log({
        outcome: "error",
        message: `Could not ${itemId ? "update" : "create"} the Monday.com item: ${failureMessage(error)}`,
        details: { ...failureDetails(error), mapped },
      });
      return { status: "failed", task };
    }
    if (monday === null) return { status: "skipped", task };

    if (itemId !== null) {
      let item: MondayItem;
      try {
        item = await monday.updateItem(itemId, mapped);
      } catch (error) {
        if (!isDeletedItem(error)) {
          await log({
            mondayItemId: itemId,
            outcome: "error",
            message: `Could not update the Monday.com item: ${failureMessage(error)}`,
            details: { ...failureDetails(error), mapped },
          });
          return { status: "failed", task };
        }
        // The linked item was deleted in Monday.com: mirror the Task to a new item.
        return createAndLink(monday, task, mapped, itemId);
      }
      await log({
        mondayItemId: item.id,
        outcome: "success",
        message: "Updated Monday item status/assignee from AgencyOS task",
        details: { mapped },
      });
      return { status: "synced", task, mondayItemId: item.id };
    }

    return createAndLink(monday, task, mapped, null);
  };

  const createAndLink = async (
    monday: MondayClient,
    task: Task,
    mapped: MondayOutboundItem,
    replaced: string | null,
  ): Promise<MondaySyncResult> => {
    const base = { tenantId: task.tenantId, taskId: task.id, direction: "outbound" as const };
    const log = (entry: Entry) => record(deps.syncLogs, { ...base, ...entry });
    const token = randomUUID();

    let claimed: Task | null;
    try {
      claimed = await deps.tasks.claimTrackerLink(task.tenantId, task.id, "mondayItemId", {
        expected: task.mondayItemId,
        token,
        now: new Date(),
      });
    } catch (error) {
      await log({
        ...(replaced ? { mondayItemId: replaced } : {}),
        outcome: "error",
        message: "Could not reserve the Task for a new Monday.com item, so none was created.",
        details: { ...failureDetails(error), mapped },
      });
      return { status: "failed", task };
    }
    if (claimed === null) return { status: "superseded", task };

    let item: MondayItem;
    try {
      item = await monday.createItem(mapped);
    } catch (error) {
      if (!mayHaveCreated(error)) {
        await deps.tasks
          .releaseTrackerLink(task.tenantId, task.id, "mondayItemId", token)
          .catch(() => undefined);
      }
      await log({
        ...(replaced ? { mondayItemId: replaced } : {}),
        outcome: "error",
        message: createFailureMessage(
          replaced
            ? `Monday.com item ${replaced} no longer exists, and a new item could not be created`
            : "Could not create the Monday.com item",
          error,
        ),
        details: { ...failureDetails(error), mapped },
      });
      return { status: "failed", task };
    }

    const mondayItemId = item.id;
    const linked = await deps.tasks
      .completeTrackerLink(task.tenantId, task.id, "mondayItemId", token, mondayItemId)
      .catch(() => null);
    if (linked === null) {
      await log({
        mondayItemId,
        outcome: "error",
        message: `Created Monday.com item ${mondayItemId} but could not save its link on the Task, so the next save of this Task creates another item.`,
        details: { mapped },
      });
      return { status: "failed", task };
    }

    await log({
      mondayItemId,
      outcome: "success",
      message: replaced
        ? `Monday.com item ${replaced} no longer exists, so the Task was mirrored to a new item and linked to it`
        : "Created Monday item from AgencyOS task",
      details: replaced ? { mapped, replacedMondayItemId: replaced } : { mapped },
    });

    // A save made while the item was being created gave way to this one;
    // `linked` holds it, so send it on now.
    if (!sameItem(mapAgencyTaskToMonday(linked), mapped)) return sync(linked);
    return { status: "synced", task: linked, mondayItemId };
  };

  return sync;
};
