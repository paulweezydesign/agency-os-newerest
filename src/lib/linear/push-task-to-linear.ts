import { randomUUID } from "node:crypto";
import { findIntegrationError } from "@/lib/integrations/errors";
import { sanitizeProviderText } from "@/lib/integrations/http";
import type { Task } from "@/lib/tasks/schemas";
import {
  TRACKER_LINK_CLAIM_TTL_MS,
  TRACKER_PUSH_STALLED_AFTER_MS,
  type ClaimedTrackerPush,
  type LinearAssigneeMatch,
  type TaskRepository,
} from "@/lib/tasks/task-repository";
import {
  LinearClientError,
  LinearIssueNotFoundError,
  type LinearClient,
  type LinearIssue,
} from "./linear-client";
import { mapAgencyTaskToLinear, type LinearOutboundIssue } from "./map-task";
import type { SyncLogRepository } from "./sync-log-repository";
import type { SyncLogCreateInput } from "./sync-log-schemas";

export type SyncTaskToLinearDeps = {
  tasks: TaskRepository;
  syncLogs: SyncLogRepository;
  /**
   * Null while Linear is not connected. Called once per push, a push made
   * again for a save that gave way included: a Linear client caches the
   * team's statuses for its lifetime.
   */
  getLinear: () => LinearClient | null;
};

/**
 * `task` is the Task a push sent: as stored when it took the claim, or as
 * linked to a new issue. When this call claimed nothing, it is the copy the
 * call was given. A push that went again for a save that gave way to it
 * answers with the last round's result.
 */
export type LinearSyncResult =
  /** Linear is not connected: nothing was claimed, mirrored or logged. */
  | { status: "skipped"; task: Task }
  | { status: "synced"; task: Task; linearIssueId: string }
  /**
   * Another push of this Task to Linear holds the claim, and this one sent
   * nothing. That push took the claim after this change was saved, so it
   * sends it; or this one marked the claim, so when that push finishes it
   * pushes the Task again as stored then. A claim that is never finished
   * (its push stopped, or Linear may have created the issue) holds for
   * TRACKER_LINK_CLAIM_TTL_MS, and the first save after that sends the Task.
   */
  | { status: "superseded"; task: Task }
  /** The failure is in the sync log. */
  | { status: "failed"; task: Task };

// Linear issue ids are UUIDs. Any other value was saved by the in-memory
// stand-in, links to no issue, and is replaced by a new issue.
const LINEAR_ISSUE_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const linkedIssueId = (task: Task): string | null =>
  task.linearIssueId !== null && LINEAR_ISSUE_ID.test(task.linearIssueId)
    ? task.linearIssueId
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
      `[linear-sync] could not record the ${entry.outcome} sync log entry: ${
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
    ...(integrationError instanceof LinearClientError && integrationError.code
      ? { code: integrationError.code }
      : {}),
  };
};

const failureMessage = (error: unknown): string =>
  findIntegrationError(error)?.message ?? "an unexpected error stopped the sync.";

/** Only a failure Linear reports as not carried out leaves no issue behind. */
const mayHaveCreated = (error: unknown): boolean =>
  findIntegrationError(error)?.outcome !== "not_performed";

/**
 * Why a create failed, for the sync log. When the issue may exist anyway, the
 * claim on the Task is kept until it expires, and the first save after that
 * creates another issue, so the entry says so.
 */
const createFailureMessage = (prefix: string, error: unknown): string => {
  const reason = failureMessage(error);
  if (!mayHaveCreated(error)) return `${prefix}: ${reason}`;
  const sentence = /[.!?]$/.test(reason) ? reason : `${reason}.`;
  const minutes = TRACKER_LINK_CLAIM_TTL_MS / 60_000;
  return `${prefix}: ${sentence} The issue may already exist in Linear. If it does, delete it there, because AgencyOS creates another issue on the first save of this Task more than ${minutes} minutes after this attempt.`;
};

const sameIssue = (left: LinearOutboundIssue, right: LinearOutboundIssue): boolean =>
  left.title === right.title &&
  left.description === right.description &&
  left.status === right.status &&
  left.assignee === right.assignee;

/**
 * What a push Linear carried out saves about the Task's assignee: the Linear
 * user the name it sent matched. Null forgets the stored match: the push sent
 * no assignee, or the client did not say whom the name matched.
 */
const assigneeMatch = (mapped: LinearOutboundIssue, issue: LinearIssue): LinearAssigneeMatch | null =>
  mapped.assignee === null || issue.matchedAssigneeId === undefined
    ? null
    : { name: mapped.assignee, userId: issue.matchedAssigneeId };

/**
 * The version of the issue a push Linear carried out keeps: its updatedAt
 * from Linear's answer, which covers every change made to the issue before
 * the push landed. Kept only when the answer shows the issue holding the
 * assignee and status the push meant, for two fields a push may not have
 * written: the assignee, not sent when no single Linear user matches it, and
 * the status, left out when Linear holds it. Otherwise a change a person made
 * there just before would read as one AgencyOS already knows, and its report
 * would be ignored. A status the push left out may be one AgencyOS has no
 * equivalent for (null): one Linear already held, or one a person set there
 * just before the push landed, whose report the webhook still logs as a
 * conflict, since no push sends such a state.
 */
const seenAt = (mapped: LinearOutboundIssue, issue: LinearIssue, statusSent: boolean): Date | undefined =>
  issue.updatedAt !== undefined &&
  issue.assignee === mapped.assignee &&
  (issue.status === mapped.status || (!statusSent && issue.status === null))
    ? issue.updatedAt
    : undefined;

const quoted = (assignee: string | null): string =>
  assignee === null ? "no one" : `"${sanitizeProviderText(assignee)}"`;

/**
 * What an update sends: the whole mapped Task, or all of it but the status
 * when Linear holds the Task's status as it is now, as far as AgencyOS knows:
 * it took it from AgencyOS, or it reported a state AgencyOS has no equivalent
 * for while the Task's status stood there. Linear then keeps its state, so
 * one AgencyOS has no equivalent for (canceled, backlog, triage) survives a
 * push of another field.
 */
const toSend = (mapped: LinearOutboundIssue, statusMirrored: boolean): Partial<LinearOutboundIssue> =>
  statusMirrored
    ? { title: mapped.title, description: mapped.description, assignee: mapped.assignee }
    : mapped;

/** Said in an entry's details when the push left Linear's state as it was. */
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
 * The entry for an issue Linear now holds. The adapter assigns only when the
 * AgencyOS name matches exactly one Linear user, and otherwise leaves the
 * issue's assignee alone, so a different assignee back means a conflict.
 */
const savedEntry = (
  issue: LinearIssue,
  mapped: LinearOutboundIssue,
  message: string,
  details: Record<string, unknown>,
): Entry =>
  issue.assignee === mapped.assignee
    ? { linearIssueId: issue.id, outcome: "success", message, details }
    : {
        linearIssueId: issue.id,
        outcome: "conflict",
        message: `${message}, but no single Linear user matches the Task assignee ${quoted(mapped.assignee)}, so the issue's assignee is ${quoted(issue.assignee)}`,
        details: { ...details, linearAssignee: issue.assignee },
      };

/**
 * Mirrors a saved Task's status and assignee (and its AgencyOS-owned title and
 * description) to Linear. Never throws: a Linear failure is written to the
 * sync log with outcome `error`. The adapter sends each write once, so nothing
 * here retries one.
 *
 * One push at a time reaches Linear for a Task. A push holds the Task's
 * Linear claim and sends the Task as stored when it took it, so an older copy
 * cannot land after a newer one. A push that finds the claim held marks it
 * and gives way; the holder finds the mark when it finishes and pushes the
 * Task again as stored then, even when that matches what it sent, because the
 * issue may have changed in Linear meanwhile. A push that creates the issue
 * sends on a change saved meanwhile once it has linked it. Linear's webhook
 * sets no mark and finds no Task before its issue is linked, so a change
 * Linear reported never by itself makes a push to Linear. An issue is created
 * only under the claim, so two pushes cannot both create one.
 *
 * A push Linear carried out saves which Linear user the Task's assignee
 * matched in the same storage write that drops its claim or links the issue,
 * so only the push holding the claim saves it, and Linear's webhook can tell
 * the echo of this push from a change without asking Linear. A push that
 * failed saves nothing.
 *
 * An update sends the status only when it changed since Linear last took it
 * from AgencyOS or reported a state AgencyOS has no equivalent for, or when
 * neither is kept: such a state, canceled for one, then lasts until the
 * Task's status changes. A state Linear reports that AgencyOS maps keeps
 * nothing, so the next push sends the status again. A create always sends it.
 * A push that sent the status and that Linear carried out keeps the status
 * revision it sent in the same write as the assignee match; a failed one
 * keeps nothing, so the next push sends the status again, unless Linear
 * reports a state AgencyOS has no equivalent for first.
 *
 * A push Linear carried out also keeps the issue's updatedAt from Linear's
 * answer in that same write, when the answer shows the issue holding the
 * Task's assignee and status as the push meant them. Linear's webhook holds
 * back a report while a push of the Task is under way, then ignores one that
 * is not newer than that version: the report of a push, which may describe a
 * Task saved over since.
 */
export const syncTaskToLinear = (deps: SyncTaskToLinearDeps) => {
  const sync = async (task: Task): Promise<LinearSyncResult> => {
    const log = logFor(deps.syncLogs, task);
    const issueId = linkedIssueId(task);

    let linear: LinearClient | null;
    try {
      linear = deps.getLinear();
    } catch (error) {
      await log({
        outcome: "error",
        message: `Could not ${issueId ? "update" : "create"} the Linear issue: ${failureMessage(error)}`,
        details: { ...failureDetails(error), mapped: mapAgencyTaskToLinear(task) },
      });
      return { status: "failed", task };
    }
    if (linear === null) return { status: "skipped", task };

    const token = randomUUID();
    let turn: Turn;
    try {
      turn = await takeTurn(task, token);
    } catch (error) {
      await log({
        ...(issueId ? { linearIssueId: issueId } : {}),
        outcome: "error",
        message: issueId
          ? "Could not reserve the Task to update its Linear issue, so the issue was not updated."
          : "Could not reserve the Task for a new Linear issue, so none was created.",
        details: { ...failureDetails(error), mapped: mapAgencyTaskToLinear(task) },
      });
      return { status: "failed", task };
    }
    if (turn.held) return push(linear, turn.claimed, token);

    const { heldSince } = turn;
    if (heldSince !== null && Date.now() - heldSince.getTime() > TRACKER_PUSH_STALLED_AFTER_MS) {
      const expires = new Date(heldSince.getTime() + TRACKER_LINK_CLAIM_TTL_MS);
      await log({
        ...(issueId ? { linearIssueId: issueId } : {}),
        outcome: "error",
        message: `This change is waiting on a push of this Task to Linear that started at ${heldSince.toISOString()} and may have stopped. The first save of this Task after ${expires.toISOString()} sends it.`,
        details: { mapped: mapAgencyTaskToLinear(task), claimedAt: heldSince.toISOString() },
      });
    }
    return { status: "superseded", task };
  };

  /**
   * Takes the Task's Linear claim, or marks the claim another push holds. When
   * that push finished in between, takes the claim again; another push that
   * has taken it by then read the Task after this change was saved.
   */
  const takeTurn = async (task: Task, token: string): Promise<Turn> => {
    const now = new Date();
    const claimed = await deps.tasks.claimTrackerPush(task.tenantId, task.id, "linearIssueId", {
      token,
      now,
    });
    if (claimed !== null) return { held: true, claimed };
    const heldSince = await deps.tasks.markTrackerPushPending(task.tenantId, task.id, "linearIssueId", now);
    if (heldSince !== null) return { held: false, heldSince };
    const retaken = await deps.tasks.claimTrackerPush(task.tenantId, task.id, "linearIssueId", {
      token,
      now: new Date(),
    });
    return retaken !== null ? { held: true, claimed: retaken } : { held: false, heldSince: null };
  };

  /**
   * Drops this push's claim, saving `linearAssignee`, `statusRevision` and
   * Linear's version in the same write when they are given. Null when another
   * push took the claim over, or it could not be dropped and expires.
   */
  const finish = (
    task: Task,
    token: string,
    linearAssignee?: LinearAssigneeMatch | null,
    statusRevision?: number,
    linearSeenAt?: Date,
  ) =>
    deps.tasks
      .finishTrackerPush(task.tenantId, task.id, "linearIssueId", token, linearAssignee, statusRevision, linearSeenAt)
      .catch(() => null);

  /**
   * Sends the Task as this push claimed it: an update when it is linked,
   * otherwise a new issue. A push that goes again starts before this one's
   * entry is written, which can post to Slack: the sooner it reads the Task,
   * the less time Linear's report of this push has to set the Task back first.
   */
  const push = async (
    linear: LinearClient,
    { task, statusRevision, statusMirrored }: ClaimedTrackerPush,
    token: string,
  ): Promise<LinearSyncResult> => {
    const log = logFor(deps.syncLogs, task);
    const mapped = mapAgencyTaskToLinear(task);
    const issueId = linkedIssueId(task);
    if (issueId === null) return createAndLink(linear, task, mapped, token, null, statusRevision);

    let issue: LinearIssue;
    try {
      issue = await linear.updateIssue(issueId, toSend(mapped, statusMirrored));
    } catch (error) {
      if (findIntegrationError(error) instanceof LinearIssueNotFoundError) {
        // The linked issue was deleted in Linear: mirror the Task to a new issue.
        return createAndLink(linear, task, mapped, token, issueId, statusRevision);
      }
      const finished = await finish(task, token);
      // A save that gave way to this push still gets its own attempt.
      const next = finished?.pending ? sync(finished.task) : null;
      await log({
        linearIssueId: issueId,
        outcome: "error",
        message: `Could not update the Linear issue: ${failureMessage(error)}`,
        details: { ...failureDetails(error), mapped, ...statusNotSent(statusMirrored) },
      });
      return next ?? { status: "failed", task };
    }

    const finished = await finish(
      task,
      token,
      assigneeMatch(mapped, issue),
      statusMirrored ? undefined : statusRevision,
      seenAt(mapped, issue, !statusMirrored),
    );
    // A save that gave way to this push is sent on even when the Task now
    // matches what this push sent: the issue may have changed in Linear since.
    const next = finished?.pending ? sync(finished.task) : null;
    await log(
      savedEntry(issue, mapped, "Updated Linear issue status/assignee from AgencyOS task", {
        mapped,
        ...statusNotSent(statusMirrored),
      }),
    );
    return next ?? { status: "synced", task, linearIssueId: issue.id };
  };

  const createAndLink = async (
    linear: LinearClient,
    task: Task,
    mapped: LinearOutboundIssue,
    token: string,
    replaced: string | null,
    statusRevision: number,
  ): Promise<LinearSyncResult> => {
    const log = logFor(deps.syncLogs, task);

    let issue: LinearIssue;
    try {
      issue = await linear.createIssue(mapped);
    } catch (error) {
      // Linear refused, so there is no issue: let the claim go. Otherwise keep
      // it until it expires, so the next pushes do not create a second issue.
      const finished = mayHaveCreated(error) ? null : await finish(task, token);
      const next = finished?.pending ? sync(finished.task) : null;
      await log({
        ...(replaced ? { linearIssueId: replaced } : {}),
        outcome: "error",
        message: createFailureMessage(
          replaced
            ? `Linear issue ${replaced} no longer exists, and a new issue could not be created`
            : "Could not create the Linear issue",
          error,
        ),
        details: { ...failureDetails(error), mapped },
      });
      return next ?? { status: "failed", task };
    }

    const linearIssueId = issue.id;
    const linked = await deps.tasks
      .completeTrackerLink(
        task.tenantId,
        task.id,
        "linearIssueId",
        token,
        linearIssueId,
        assigneeMatch(mapped, issue),
        statusRevision,
        seenAt(mapped, issue, true),
      )
      .catch(() => null);
    if (linked === null) {
      await log({
        linearIssueId,
        outcome: "error",
        message: `Created Linear issue ${linearIssueId} but could not save its link on the Task. Delete it in Linear, because AgencyOS creates another issue on the first save of this Task more than ${TRACKER_LINK_CLAIM_TTL_MS / 60_000} minutes after this attempt.`,
        details: { mapped },
      });
      return { status: "failed", task };
    }

    // A save made while the issue was being created gave way to this push;
    // `linked` holds it, so send it on now.
    const next = sameIssue(mapAgencyTaskToLinear(linked), mapped) ? null : sync(linked);
    await log(
      replaced
        ? savedEntry(
            issue,
            mapped,
            `Linear issue ${replaced} no longer exists, so the Task was mirrored to a new issue and linked to it`,
            { mapped, replacedLinearIssueId: replaced },
          )
        : savedEntry(issue, mapped, "Created Linear issue from AgencyOS task", { mapped }),
    );
    return next ?? { status: "synced", task: linked, linearIssueId };
  };

  return sync;
};
