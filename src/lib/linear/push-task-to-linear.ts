import { randomUUID } from "node:crypto";
import { findIntegrationError } from "@/lib/integrations/errors";
import { sanitizeProviderText } from "@/lib/integrations/http";
import type { Task } from "@/lib/tasks/schemas";
import {
  TRACKER_LINK_CLAIM_TTL_MS,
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
   * Null while Linear is not connected. Called once per Task save: a Linear
   * client caches the team's statuses for its lifetime.
   */
  getLinear: () => LinearClient | null;
};

export type LinearSyncResult =
  /** Linear is not connected: nothing was mirrored and nothing was logged. */
  | { status: "skipped"; task: Task }
  | { status: "synced"; task: Task; linearIssueId: string }
  /**
   * Another save of this Task is creating its issue. That save mirrors the
   * Task as stored once it has linked the issue, this change included.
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

const quoted = (assignee: string | null): string =>
  assignee === null ? "no one" : `"${sanitizeProviderText(assignee)}"`;

type Entry = Omit<SyncLogCreateInput, "tenantId" | "taskId" | "direction">;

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
 * sync log with outcome `error` and the Task comes back as it was saved. The
 * adapter sends each write once, so nothing here retries. An issue is only
 * created under a claim on the Task, so two saves racing cannot both create one.
 */
export const syncTaskToLinear = (deps: SyncTaskToLinearDeps) => {
  const sync = async (task: Task): Promise<LinearSyncResult> => {
    const base = { tenantId: task.tenantId, taskId: task.id, direction: "outbound" as const };
    const log = (entry: Entry) => record(deps.syncLogs, { ...base, ...entry });
    const mapped = mapAgencyTaskToLinear(task);
    const issueId = linkedIssueId(task);

    let linear: LinearClient | null;
    try {
      linear = deps.getLinear();
    } catch (error) {
      await log({
        outcome: "error",
        message: `Could not ${issueId ? "update" : "create"} the Linear issue: ${failureMessage(error)}`,
        details: { ...failureDetails(error), mapped },
      });
      return { status: "failed", task };
    }
    if (linear === null) return { status: "skipped", task };

    if (issueId !== null) {
      let issue: LinearIssue;
      try {
        issue = await linear.updateIssue(issueId, mapped);
      } catch (error) {
        if (!(findIntegrationError(error) instanceof LinearIssueNotFoundError)) {
          await log({
            linearIssueId: issueId,
            outcome: "error",
            message: `Could not update the Linear issue: ${failureMessage(error)}`,
            details: { ...failureDetails(error), mapped },
          });
          return { status: "failed", task };
        }
        // The linked issue was deleted in Linear: mirror the Task to a new issue.
        return createAndLink(linear, task, mapped, issueId);
      }
      await log(
        savedEntry(issue, mapped, "Updated Linear issue status/assignee from AgencyOS task", {
          mapped,
        }),
      );
      return { status: "synced", task, linearIssueId: issue.id };
    }

    return createAndLink(linear, task, mapped, null);
  };

  const createAndLink = async (
    linear: LinearClient,
    task: Task,
    mapped: LinearOutboundIssue,
    replaced: string | null,
  ): Promise<LinearSyncResult> => {
    const base = { tenantId: task.tenantId, taskId: task.id, direction: "outbound" as const };
    const log = (entry: Entry) => record(deps.syncLogs, { ...base, ...entry });
    const token = randomUUID();

    let claimed: Task | null;
    try {
      claimed = await deps.tasks.claimTrackerLink(task.tenantId, task.id, "linearIssueId", {
        expected: task.linearIssueId,
        token,
        now: new Date(),
      });
    } catch (error) {
      await log({
        ...(replaced ? { linearIssueId: replaced } : {}),
        outcome: "error",
        message: "Could not reserve the Task for a new Linear issue, so none was created.",
        details: { ...failureDetails(error), mapped },
      });
      return { status: "failed", task };
    }
    if (claimed === null) return { status: "superseded", task };

    let issue: LinearIssue;
    try {
      issue = await linear.createIssue(mapped);
    } catch (error) {
      if (!mayHaveCreated(error)) {
        await deps.tasks
          .releaseTrackerLink(task.tenantId, task.id, "linearIssueId", token)
          .catch(() => undefined);
      }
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
      return { status: "failed", task };
    }

    const linearIssueId = issue.id;
    const linked = await deps.tasks
      .completeTrackerLink(task.tenantId, task.id, "linearIssueId", token, linearIssueId)
      .catch(() => null);
    if (linked === null) {
      await log({
        linearIssueId,
        outcome: "error",
        message: `Created Linear issue ${linearIssueId} but could not save its link on the Task, so the next save of this Task creates another issue.`,
        details: { mapped },
      });
      return { status: "failed", task };
    }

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

    // A save made while the issue was being created gave way to this one;
    // `linked` holds it, so send it on now.
    if (!sameIssue(mapAgencyTaskToLinear(linked), mapped)) return sync(linked);
    return { status: "synced", task: linked, linearIssueId };
  };

  return sync;
};
