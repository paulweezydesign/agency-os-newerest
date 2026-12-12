import { randomUUID } from "node:crypto";
import { findIntegrationError } from "@/lib/integrations/errors";
import type { Task } from "@/lib/tasks/schemas";
import {
  TRACKER_LINK_CLAIM_TTL_MS,
  TRACKER_PUSH_STALLED_AFTER_MS,
  type ClaimedTrackerPush,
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
   * Null while Monday.com is not connected. Called once per push, a push made
   * again for a save that gave way included, so a change to the
   * configuration applies to the next push.
   */
  getMonday: () => MondayClient | null;
};

/**
 * `task` is the Task a push sent: as stored when it took the claim, or as
 * linked to a new item. When this call claimed nothing, it is the copy the
 * call was given. A push that went again for a save that gave way to it
 * answers with the last round's result.
 */
export type MondaySyncResult =
  /** Monday.com is not connected: nothing was claimed, mirrored or logged. */
  | { status: "skipped"; task: Task }
  | { status: "synced"; task: Task; mondayItemId: string }
  /**
   * Another push of this Task to Monday.com holds the claim, and this one sent
   * nothing. That push took the claim after this change was saved, so it
   * sends it; or this one marked the claim, so when that push finishes it
   * pushes the Task again as stored then. A claim that is never finished (its
   * push stopped, or Monday.com may have created the item) holds for
   * TRACKER_LINK_CLAIM_TTL_MS, and the first save after that sends the Task.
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

/**
 * What an update sends: the whole mapped Task, or all of it but the status
 * when Monday.com holds the Task's status as it is now, as far as AgencyOS
 * knows: it took it from AgencyOS, or it reported a label AgencyOS has no
 * equivalent for while the Task's status stood there. Monday.com then keeps
 * its label, so one AgencyOS has no equivalent for (such as Stuck) survives a
 * push of another field.
 */
const toSend = (mapped: MondayOutboundItem, statusMirrored: boolean): Partial<MondayOutboundItem> =>
  statusMirrored
    ? { title: mapped.title, description: mapped.description, assignee: mapped.assignee }
    : mapped;

/** Said in an entry's details when the push left Monday.com's label as it was. */
const statusNotSent = (statusMirrored: boolean) => (statusMirrored ? { statusSent: false } : {});

type Entry = Omit<SyncLogCreateInput, "tenantId" | "taskId" | "direction">;

const logFor =
  (syncLogs: SyncLogRepository, task: Task) =>
  (entry: Entry): Promise<void> =>
    record(syncLogs, { tenantId: task.tenantId, taskId: task.id, direction: "outbound", ...entry });

/**
 * This push holds the claim it took, or gave way to the push that holds it:
 * one taken at `heldSince` and now marked, or (null) one taken after this
 * change was saved.
 */
type Turn = { held: true; claimed: ClaimedTrackerPush } | { held: false; heldSince: Date | null };

/**
 * Mirrors a saved Task's status and assignee (and its AgencyOS-owned title and
 * description, shortened to Monday.com's limits) to Monday.com. Never throws:
 * a Monday.com failure is written to the sync log with outcome `error`. The
 * adapter sends each write once, so nothing here retries one.
 *
 * One push at a time reaches Monday.com for a Task. A push holds the Task's
 * Monday.com claim and sends the Task as stored when it took it, so an older
 * copy cannot land after a newer one. A push that finds the claim held marks
 * it and gives way; the holder finds the mark when it finishes and pushes the
 * Task again as stored then, even when that matches what it sent, because the
 * item may have changed in Monday.com meanwhile. A push that creates the item
 * sends on a change saved meanwhile once it has linked it. Monday.com's
 * webhook sets no mark and finds no Task before its item is linked, so a
 * change Monday.com reported never by itself makes a push to Monday.com. An
 * item is created only under the claim, so two pushes cannot both create one.
 *
 * An update sends the status only when it changed since Monday.com last took
 * it from AgencyOS or reported a label AgencyOS has no equivalent for, or when
 * neither is kept: such a label, Stuck for one, then lasts until the Task's
 * status changes. A label Monday.com reports that AgencyOS maps keeps
 * nothing, so the next push sends the status again. A create always sends it.
 * A push that sent the status and that Monday.com carried out keeps the
 * status revision it sent in the same storage write that drops its claim or
 * links the item; a failed one keeps nothing, so the next push sends the
 * status again, unless Monday.com reports a label AgencyOS has no equivalent
 * for first.
 */
export const syncTaskToMonday = (deps: SyncTaskToMondayDeps) => {
  const sync = async (task: Task): Promise<MondaySyncResult> => {
    const log = logFor(deps.syncLogs, task);
    const itemId = linkedItemId(task);

    let monday: MondayClient | null;
    try {
      monday = deps.getMonday();
    } catch (error) {
      await log({
        outcome: "error",
        message: `Could not ${itemId ? "update" : "create"} the Monday.com item: ${failureMessage(error)}`,
        details: { ...failureDetails(error), mapped: mapAgencyTaskToMonday(task) },
      });
      return { status: "failed", task };
    }
    if (monday === null) return { status: "skipped", task };

    const token = randomUUID();
    let turn: Turn;
    try {
      turn = await takeTurn(task, token);
    } catch (error) {
      await log({
        ...(itemId ? { mondayItemId: itemId } : {}),
        outcome: "error",
        message: itemId
          ? "Could not reserve the Task to update its Monday.com item, so the item was not updated."
          : "Could not reserve the Task for a new Monday.com item, so none was created.",
        details: { ...failureDetails(error), mapped: mapAgencyTaskToMonday(task) },
      });
      return { status: "failed", task };
    }
    if (turn.held) return push(monday, turn.claimed, token);

    const { heldSince } = turn;
    if (heldSince !== null && Date.now() - heldSince.getTime() > TRACKER_PUSH_STALLED_AFTER_MS) {
      const expires = new Date(heldSince.getTime() + TRACKER_LINK_CLAIM_TTL_MS);
      await log({
        ...(itemId ? { mondayItemId: itemId } : {}),
        outcome: "error",
        message: `This change is waiting on a push of this Task to Monday.com that started at ${heldSince.toISOString()} and may have stopped. The first save of this Task after ${expires.toISOString()} sends it.`,
        details: { mapped: mapAgencyTaskToMonday(task), claimedAt: heldSince.toISOString() },
      });
    }
    return { status: "superseded", task };
  };

  /**
   * Takes the Task's Monday.com claim, or marks the claim another push holds.
   * When that push finished in between, takes the claim again; another push
   * that has taken it by then read the Task after this change was saved.
   */
  const takeTurn = async (task: Task, token: string): Promise<Turn> => {
    const now = new Date();
    const claimed = await deps.tasks.claimTrackerPush(task.tenantId, task.id, "mondayItemId", {
      token,
      now,
    });
    if (claimed !== null) return { held: true, claimed };
    const heldSince = await deps.tasks.markTrackerPushPending(task.tenantId, task.id, "mondayItemId", now);
    if (heldSince !== null) return { held: false, heldSince };
    const retaken = await deps.tasks.claimTrackerPush(task.tenantId, task.id, "mondayItemId", {
      token,
      now: new Date(),
    });
    return retaken !== null ? { held: true, claimed: retaken } : { held: false, heldSince: null };
  };

  /**
   * Drops this push's claim, saving `statusRevision` in the same write when it
   * is given. Null when another push took it over, or it could not be dropped
   * and expires.
   */
  const finish = (task: Task, token: string, statusRevision?: number) =>
    deps.tasks
      .finishTrackerPush(task.tenantId, task.id, "mondayItemId", token, undefined, statusRevision)
      .catch(() => null);

  /**
   * Sends the Task as this push claimed it: an update when it is linked,
   * otherwise a new item. A push that goes again starts before this one's
   * entry is written, which can post to Slack: the sooner it reads the Task,
   * the less time Monday.com's report of this push has to set the Task back
   * first.
   */
  const push = async (
    monday: MondayClient,
    { task, statusRevision, statusMirrored }: ClaimedTrackerPush,
    token: string,
  ): Promise<MondaySyncResult> => {
    const log = logFor(deps.syncLogs, task);
    const mapped = mapAgencyTaskToMonday(task);
    const itemId = linkedItemId(task);
    if (itemId === null) return createAndLink(monday, task, mapped, token, null, statusRevision);

    let item: MondayItem;
    try {
      item = await monday.updateItem(itemId, toSend(mapped, statusMirrored));
    } catch (error) {
      if (isDeletedItem(error)) {
        // The linked item was deleted in Monday.com: mirror the Task to a new item.
        return createAndLink(monday, task, mapped, token, itemId, statusRevision);
      }
      const finished = await finish(task, token);
      // A save that gave way to this push still gets its own attempt.
      const next = finished?.pending ? sync(finished.task) : null;
      await log({
        mondayItemId: itemId,
        outcome: "error",
        message: `Could not update the Monday.com item: ${failureMessage(error)}`,
        details: { ...failureDetails(error), mapped, ...statusNotSent(statusMirrored) },
      });
      return next ?? { status: "failed", task };
    }

    const finished = await finish(task, token, statusMirrored ? undefined : statusRevision);
    // A save that gave way to this push is sent on even when the Task now
    // matches what this push sent: the item may have changed in Monday.com since.
    const next = finished?.pending ? sync(finished.task) : null;
    await log({
      mondayItemId: item.id,
      outcome: "success",
      message: "Updated Monday item status/assignee from AgencyOS task",
      details: { mapped, ...statusNotSent(statusMirrored) },
    });
    return next ?? { status: "synced", task, mondayItemId: item.id };
  };

  const createAndLink = async (
    monday: MondayClient,
    task: Task,
    mapped: MondayOutboundItem,
    token: string,
    replaced: string | null,
    statusRevision: number,
  ): Promise<MondaySyncResult> => {
    const log = logFor(deps.syncLogs, task);

    let item: MondayItem;
    try {
      item = await monday.createItem(mapped);
    } catch (error) {
      // Monday.com refused, so there is no item: let the claim go. Otherwise
      // keep it until it expires, so the next pushes do not create a second item.
      const finished = mayHaveCreated(error) ? null : await finish(task, token);
      const next = finished?.pending ? sync(finished.task) : null;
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
      return next ?? { status: "failed", task };
    }

    const mondayItemId = item.id;
    const linked = await deps.tasks
      .completeTrackerLink(task.tenantId, task.id, "mondayItemId", token, mondayItemId, undefined, statusRevision)
      .catch(() => null);
    if (linked === null) {
      await log({
        mondayItemId,
        outcome: "error",
        message: `Created Monday.com item ${mondayItemId} but could not save its link on the Task. Delete it in Monday.com, because AgencyOS creates another item on the first save of this Task more than ${TRACKER_LINK_CLAIM_TTL_MS / 60_000} minutes after this attempt.`,
        details: { mapped },
      });
      return { status: "failed", task };
    }

    // A save made while the item was being created gave way to this push;
    // `linked` holds it, so send it on now.
    const next = sameItem(mapAgencyTaskToMonday(linked), mapped) ? null : sync(linked);
    await log({
      mondayItemId,
      outcome: "success",
      message: replaced
        ? `Monday.com item ${replaced} no longer exists, so the Task was mirrored to a new item and linked to it`
        : "Created Monday item from AgencyOS task",
      details: replaced ? { mapped, replacedMondayItemId: replaced } : { mapped },
    });
    return next ?? { status: "synced", task: linked, mondayItemId };
  };

  return sync;
};
