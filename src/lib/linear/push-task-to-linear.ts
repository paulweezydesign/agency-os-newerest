import { randomUUID } from "node:crypto";
import { findIntegrationError } from "@/lib/integrations/errors";
import { sanitizeProviderText } from "@/lib/integrations/http";
import type { Task } from "@/lib/tasks/schemas";
import {
  TRACKER_LINK_CLAIM_TTL_MS,
  TRACKER_PUSH_STALLED_AFTER_MS,
  type ClaimedTrackerPush,
  type LinearAssigneeMatch,
  type LinearSeenAt,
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

/**
 * Only a failure Linear reports as not carried out leaves no issue behind,
 * and leaves an issue as it was.
 */
const mayHaveCarriedOut = (error: unknown): boolean =>
  findIntegrationError(error)?.outcome !== "not_performed";

/**
 * Why a create failed, for the sync log. When the issue may exist anyway, the
 * claim on the Task is kept until it expires, and the first save after that
 * creates another issue, so the entry says so.
 */
const createFailureMessage = (prefix: string, error: unknown): string => {
  const reason = failureMessage(error);
  if (!mayHaveCarriedOut(error)) return `${prefix}: ${reason}`;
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
 * What a push Linear carried out that sent the assignee saves about it: the
 * Linear user the name it sent matched, or no one for a push of no one. Null
 * forgets the stored match: the client did not say whom the name matched.
 */
const assigneeMatch = (mapped: LinearOutboundIssue, issue: LinearIssue): LinearAssigneeMatch | null => {
  if (mapped.assignee === null) return { name: null, userId: null };
  return issue.matchedAssigneeId === undefined ? null : { name: mapped.assignee, userId: issue.matchedAssigneeId };
};

/**
 * The versions of the issue a push Linear carried out keeps: its updatedAt
 * from Linear's answer, which covers every change made to the issue before
 * the push landed. Each is kept only when the answer shows the issue holding
 * the Task's value, since a push may not have written it: the assignee is
 * not sent when no single Linear user matches it or Linear holds it already
 * (`held`, the user it holds), and the status is left out when Linear holds
 * it. Otherwise a change a person made there just before would read as one
 * AgencyOS already knows, and its report would be ignored. The issue's
 * version needs both; a status the push left out may also be one AgencyOS
 * has no equivalent for (null): one Linear already held, or one a person set
 * there just before the push landed, whose report the webhook still logs as
 * a conflict, since no push sends such a state. The assignee's own version
 * is kept only by a push that sent it, with the match it saves: the match
 * tells what Linear holds while no later version of the assignee is known.
 */
const seenAt = (
  mapped: LinearOutboundIssue,
  issue: LinearIssue,
  statusSent: boolean,
  held: LinearAssigneeMatch | null,
): LinearSeenAt => {
  if (issue.updatedAt === undefined) return {};
  const status = issue.status === mapped.status;
  const assignee = held === null ? issue.assignee === mapped.assignee : issue.assigneeId === held.userId;
  return {
    ...(assignee && (status || (!statusSent && issue.status === null)) ? { issue: issue.updatedAt } : {}),
    ...(status ? { status: issue.updatedAt } : {}),
    ...(assignee && held === null ? { assignee: issue.updatedAt } : {}),
  };
};

const quoted = (assignee: string | null): string =>
  assignee === null ? "no one" : `"${sanitizeProviderText(assignee)}"`;

/**
 * What an update sends: the whole mapped Task, but the status when Linear
 * holds the Task's status as it is now, as far as AgencyOS knows (it took it
 * from AgencyOS, or it reported a state AgencyOS has no equivalent for while
 * the Task's status stood there), and the assignee when Linear holds the
 * Task's assignee as far as AgencyOS knows (ClaimedTrackerPush). Linear then
 * keeps what it holds, so a state AgencyOS has no equivalent for (canceled,
 * backlog, triage) survives a push of another field, and so does an assignee
 * changed in Linear while the push was under way.
 */
const toSend = (
  mapped: LinearOutboundIssue,
  statusMirrored: boolean,
  assigneeMirrored: boolean,
): Partial<LinearOutboundIssue> => {
  const { status, assignee, ...owned } = mapped;
  return { ...owned, ...(statusMirrored ? {} : { status }), ...(assigneeMirrored ? {} : { assignee }) };
};

/** Said in an entry's details for each field the push left as Linear held it. */
const leftOut = (statusMirrored: boolean, assigneeMirrored: boolean) => ({
  ...(statusMirrored ? { statusSent: false } : {}),
  ...(assigneeMirrored ? { assigneeSent: false } : {}),
});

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
 * issue's assignee alone, so a different assignee back means a conflict,
 * unless the push did not send the assignee: then it was changed in Linear,
 * and Linear's report of that change comes to the webhook.
 */
const savedEntry = (
  issue: LinearIssue,
  mapped: LinearOutboundIssue,
  message: string,
  details: Record<string, unknown>,
  assigneeSent = true,
): Entry =>
  !assigneeSent || issue.assignee === mapped.assignee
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
 * An update leaves the assignee out while Linear holds the Task's assignee
 * as far as AgencyOS knows: the last push that Linear carried out sent this
 * assignee, Linear took it, AgencyOS knows no later version of the issue's
 * assignee than that push's answer, and this push did not take over an
 * expired claim, whose push may have sent another assignee without saving
 * what it matched. So a push of another field never undoes an assignee
 * changed in Linear while it was under way, and Linear's report of that
 * change is applied. A push that left the assignee out keeps the saved match
 * as it is; one that sent it and that Linear may have carried out without
 * answering forgets it.
 *
 * A push Linear carried out also keeps the issue's updatedAt from Linear's
 * answer in that same write: for the issue when the answer shows the issue
 * holding the Task's assignee and status as the push meant them, for the
 * status when it shows the Task's status, and for the assignee when the push
 * sent it and the answer shows it. Linear's webhook holds back a report
 * while a push of the Task is under way, then ignores one that is not newer
 * than those versions: the report of a push, which may describe a Task saved
 * over since.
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
   * Linear's versions in the same write when they are given. Null when
   * another push took the claim over, or it could not be dropped and expires.
   */
  const finish = (
    task: Task,
    token: string,
    linearAssignee?: LinearAssigneeMatch | null,
    statusRevision?: number,
    linearSeenAt?: LinearSeenAt,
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
    { task, statusRevision, statusMirrored, assigneeMirrored }: ClaimedTrackerPush,
    token: string,
  ): Promise<LinearSyncResult> => {
    const log = logFor(deps.syncLogs, task);
    const mapped = mapAgencyTaskToLinear(task);
    const issueId = linkedIssueId(task);
    if (issueId === null) return createAndLink(linear, task, mapped, token, null, statusRevision);
    const assigneeSent = assigneeMirrored === null;

    let issue: LinearIssue;
    try {
      issue = await linear.updateIssue(issueId, toSend(mapped, statusMirrored, !assigneeSent));
    } catch (error) {
      if (findIntegrationError(error) instanceof LinearIssueNotFoundError) {
        // The linked issue was deleted in Linear: mirror the Task to a new issue.
        return createAndLink(linear, task, mapped, token, issueId, statusRevision);
      }
      // An update that sent the assignee and that Linear may have carried out
      // leaves Linear holding what it sent, or not: forget the saved match.
      const finished = await finish(task, token, assigneeSent && mayHaveCarriedOut(error) ? null : undefined);
      // A save that gave way to this push still gets its own attempt.
      const next = finished?.pending ? sync(finished.task) : null;
      await log({
        linearIssueId: issueId,
        outcome: "error",
        message: `Could not update the Linear issue: ${failureMessage(error)}`,
        details: { ...failureDetails(error), mapped, ...leftOut(statusMirrored, !assigneeSent) },
      });
      return next ?? { status: "failed", task };
    }

    const finished = await finish(
      task,
      token,
      assigneeSent ? assigneeMatch(mapped, issue) : undefined,
      statusMirrored ? undefined : statusRevision,
      seenAt(mapped, issue, !statusMirrored, assigneeMirrored),
    );
    // A save that gave way to this push is sent on even when the Task now
    // matches what this push sent: the issue may have changed in Linear since.
    const next = finished?.pending ? sync(finished.task) : null;
    await log(
      savedEntry(
        issue,
        mapped,
        "Updated Linear issue status/assignee from AgencyOS task",
        { mapped, ...leftOut(statusMirrored, !assigneeSent) },
        assigneeSent,
      ),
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
      const finished = mayHaveCarriedOut(error) ? null : await finish(task, token);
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
        seenAt(mapped, issue, true, null),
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
