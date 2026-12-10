import {
  findIntegrationError,
  IntegrationNotConfiguredError,
} from "@/lib/integrations/errors";
import type { Task } from "@/lib/tasks/schemas";
import type { TaskRepository } from "@/lib/tasks/task-repository";
import { LinearClientError, type LinearClient } from "./linear-client";
import { mapAgencyTaskToLinear } from "./map-task";
import type { SyncLogRepository } from "./sync-log-repository";
import type { SyncLogCreateInput } from "./sync-log-schemas";

export type SyncTaskToLinearDeps = {
  tasks: TaskRepository;
  syncLogs: SyncLogRepository;
  /** Called once per Task save: a Linear client caches the team's statuses for its lifetime. */
  getLinear: () => LinearClient;
};

export type LinearSyncResult =
  /** Linear is not connected: nothing was mirrored and nothing was logged. */
  | { status: "skipped"; task: Task }
  | { status: "synced"; task: Task; linearIssueId: string }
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

/**
 * Mirrors a saved Task's status and assignee (and its AgencyOS-owned title and
 * description) to Linear. Never throws: a Linear failure is written to the
 * sync log with outcome `error` and the Task comes back as it was saved. The
 * adapter sends each write once, so nothing here retries.
 */
export const syncTaskToLinear =
  (deps: SyncTaskToLinearDeps) =>
  async (task: Task): Promise<LinearSyncResult> => {
    const mapped = mapAgencyTaskToLinear(task);
    const issueId = linkedIssueId(task);
    const base = { tenantId: task.tenantId, taskId: task.id, direction: "outbound" as const };

    let linearIssueId: string;
    try {
      const linear = deps.getLinear();
      const issue = issueId
        ? await linear.updateIssue(issueId, mapped)
        : await linear.createIssue(mapped);
      linearIssueId = issue.id;
    } catch (error) {
      if (findIntegrationError(error) instanceof IntegrationNotConfiguredError) {
        return { status: "skipped", task };
      }
      const integrationError = findIntegrationError(error);
      await record(deps.syncLogs, {
        ...base,
        ...(issueId ? { linearIssueId: issueId } : {}),
        outcome: "error",
        message: `Could not ${issueId ? "update" : "create"} the Linear issue: ${
          integrationError?.message ?? "an unexpected error stopped the sync."
        }`,
        details: { ...failureDetails(error), mapped },
      });
      return { status: "failed", task };
    }

    if (issueId) {
      await record(deps.syncLogs, {
        ...base,
        linearIssueId,
        outcome: "success",
        message: "Updated Linear issue status/assignee from AgencyOS task",
        details: { mapped },
      });
      return { status: "synced", task, linearIssueId };
    }

    let linked: Task | null;
    try {
      linked = await deps.tasks.updateByTenantAndId(task.tenantId, task.id, {
        linearIssueId,
      });
    } catch {
      linked = null;
    }
    if (linked === null) {
      await record(deps.syncLogs, {
        ...base,
        linearIssueId,
        outcome: "error",
        message: `Created Linear issue ${linearIssueId} but could not save its link on the Task, so the next save of this Task creates another issue.`,
        details: { mapped },
      });
      return { status: "failed", task };
    }

    await record(deps.syncLogs, {
      ...base,
      linearIssueId,
      outcome: "success",
      message: "Created Linear issue from AgencyOS task",
      details: { mapped },
    });
    return { status: "synced", task: linked, linearIssueId };
  };
