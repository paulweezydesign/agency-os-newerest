import {
  findIntegrationError,
  IntegrationNotConfiguredError,
} from "@/lib/integrations/errors";
import type { Task } from "@/lib/tasks/schemas";
import type { TaskRepository } from "@/lib/tasks/task-repository";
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
  /** Called once per Task save, so a change to the configuration applies to the next save. */
  getMonday: () => MondayClient;
};

export type MondaySyncResult =
  /** Monday.com is not connected: nothing was mirrored and nothing was logged. */
  | { status: "skipped"; task: Task }
  | { status: "synced"; task: Task; mondayItemId: string }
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

type Attempt =
  | { kind: "updated"; item: MondayItem }
  | { kind: "created"; item: MondayItem; replaced?: string }
  | { kind: "skipped" }
  | { kind: "failed"; entry: Omit<SyncLogCreateInput, "tenantId" | "taskId" | "direction"> };

const sendToMonday = async (
  deps: SyncTaskToMondayDeps,
  itemId: string | null,
  mapped: MondayOutboundItem,
): Promise<Attempt> => {
  try {
    const monday = deps.getMonday();
    if (itemId === null) {
      return { kind: "created", item: await monday.createItem(mapped) };
    }
    try {
      return { kind: "updated", item: await monday.updateItem(itemId, mapped) };
    } catch (error) {
      if (!isDeletedItem(error)) throw error;
    }

    // The linked item was deleted in Monday.com: mirror the Task to a new item.
    try {
      return { kind: "created", item: await monday.createItem(mapped), replaced: itemId };
    } catch (error) {
      return {
        kind: "failed",
        entry: {
          mondayItemId: itemId,
          outcome: "error",
          message: `Monday.com item ${itemId} no longer exists, and a new item could not be created: ${failureMessage(error)}`,
          details: { ...failureDetails(error), mapped },
        },
      };
    }
  } catch (error) {
    if (findIntegrationError(error) instanceof IntegrationNotConfiguredError) {
      return { kind: "skipped" };
    }
    return {
      kind: "failed",
      entry: {
        ...(itemId ? { mondayItemId: itemId } : {}),
        outcome: "error",
        message: `Could not ${itemId ? "update" : "create"} the Monday.com item: ${failureMessage(error)}`,
        details: { ...failureDetails(error), mapped },
      },
    };
  }
};

/**
 * Mirrors a saved Task's status and assignee (and its AgencyOS-owned title and
 * description, shortened to Monday.com's limits) to Monday.com. Never throws:
 * a Monday.com failure is written to the sync log with outcome `error` and the
 * Task comes back as it was saved. The adapter sends each write once, so
 * nothing here retries.
 */
export const syncTaskToMonday =
  (deps: SyncTaskToMondayDeps) =>
  async (task: Task): Promise<MondaySyncResult> => {
    const mapped = mapAgencyTaskToMonday(task);
    const itemId = linkedItemId(task);
    const base = { tenantId: task.tenantId, taskId: task.id, direction: "outbound" as const };

    const attempt = await sendToMonday(deps, itemId, mapped);
    switch (attempt.kind) {
      case "skipped":
        return { status: "skipped", task };
      case "failed":
        await record(deps.syncLogs, { ...base, ...attempt.entry });
        return { status: "failed", task };
      case "updated":
        await record(deps.syncLogs, {
          ...base,
          mondayItemId: attempt.item.id,
          outcome: "success",
          message: "Updated Monday item status/assignee from AgencyOS task",
          details: { mapped },
        });
        return { status: "synced", task, mondayItemId: attempt.item.id };
      case "created":
        break;
      default: {
        const _exhaustive: never = attempt;
        return _exhaustive;
      }
    }

    const mondayItemId = attempt.item.id;
    let linked: Task | null;
    try {
      linked = await deps.tasks.updateByTenantAndId(task.tenantId, task.id, {
        mondayItemId,
      });
    } catch {
      linked = null;
    }
    if (linked === null) {
      await record(deps.syncLogs, {
        ...base,
        mondayItemId,
        outcome: "error",
        message: `Created Monday.com item ${mondayItemId} but could not save its link on the Task, so the next save of this Task creates another item.`,
        details: { mapped },
      });
      return { status: "failed", task };
    }

    await record(deps.syncLogs, {
      ...base,
      mondayItemId,
      outcome: "success",
      message: attempt.replaced
        ? `Monday.com item ${attempt.replaced} no longer exists, so the Task was mirrored to a new item and linked to it`
        : "Created Monday item from AgencyOS task",
      details: attempt.replaced
        ? { mapped, replacedMondayItemId: attempt.replaced }
        : { mapped },
    });
    return { status: "synced", task: linked, mondayItemId };
  };
