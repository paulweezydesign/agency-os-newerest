import {
  findIntegrationError,
  type IntegrationError,
} from "@/lib/integrations/errors";
import { sanitizeProviderText } from "@/lib/integrations/http";
import type { Task } from "@/lib/tasks/schemas";
import type { TaskRepository } from "@/lib/tasks/task-repository";
import type { LinearIssueUpdateEvent } from "./linear-webhook-schemas";
import {
  mapLinearIssueUpdate,
  type LinearInboundChange,
  type LinearInboundPatch,
} from "./map-task";
import type { SyncLogRepository } from "./sync-log-repository";

export type ApplyLinearWebhookResult = {
  outcome: "success" | "conflict" | "rejected-field" | "unchanged";
  taskId: string;
  patch: LinearInboundPatch;
  rejectedFields: Array<"title" | "description">;
  message: string;
};

export type ApplyLinearWebhookDeps = {
  event: LinearIssueUpdateEvent;
  task: Task;
  tasks: TaskRepository;
  syncLogs: SyncLogRepository;
  /**
   * The Linear user an AgencyOS assignee is mirrored to, through the Linear
   * API. Asked only when no match saved by the last push to Linear is known
   * for the Task's current assignee: none is stored, it is for another
   * assignee, or it cannot be read.
   */
  findUserId: (name: string) => Promise<string | null>;
};

/**
 * Linear could not be asked who the Task's assignee is, for a reason that
 * may pass (5xx, 429 or no answer). Nothing was applied or logged; answer so
 * that Linear sends the event again: https://linear.app/developers/webhooks
 */
export class LinearAssigneeCheckDeferredError extends Error {
  constructor(cause: IntegrationError) {
    super(`AgencyOS could not check the Linear assignee yet: ${cause.message}`, { cause });
    this.name = "LinearAssigneeCheckDeferredError";
  }
}

const mayPassOnRetry = (error: IntegrationError): boolean =>
  error.retryable ||
  error.status === 408 ||
  error.status === 429 ||
  (error.status !== undefined && error.status >= 500);

const withoutAssignee = ({ status }: LinearInboundPatch): LinearInboundPatch =>
  status === undefined ? {} : { status };

/**
 * Outbound, an AgencyOS assignee is matched to a Linear user by name, display
 * name or email; the webhook names the user only by name and email. When the
 * Task's assignee already resolves to the user Linear now names, the event is
 * the echo of AgencyOS's own update, and the Task keeps its assignee. The
 * match the last push to Linear saved answers that while it is for the
 * Task's current assignee, without asking Linear; otherwise Linear is asked.
 */
const dropAssigneeEcho = async (
  change: LinearInboundChange,
  { event, task, tasks, findUserId }: ApplyLinearWebhookDeps,
): Promise<LinearInboundChange> => {
  const user = event.data.assignee;
  if (typeof change.patch.assignee !== "string" || !user || task.assignee === null) {
    return change;
  }
  const echo = { ...change, patch: withoutAssignee(change.patch) };
  // A match that cannot be read is not known, so Linear is asked as before.
  const saved = await tasks.getLinearAssigneeMatch(task.tenantId, task.id).catch(() => null);
  if (saved?.name === task.assignee) {
    // A saved null means the assignee matches no Linear user: a real change.
    return saved.userId === user.id ? echo : change;
  }
  let current: string | null;
  try {
    current = await findUserId(task.assignee);
  } catch (error) {
    const integrationError = findIntegrationError(error);
    if (integrationError !== null && mayPassOnRetry(integrationError)) {
      throw new LinearAssigneeCheckDeferredError(integrationError);
    }
    return {
      ...change,
      patch: withoutAssignee(change.patch),
      conflicts: [
        ...change.conflicts,
        `Linear assigned the issue to ${sanitizeProviderText(change.patch.assignee)}, but AgencyOS could not check whether that is already the Task's assignee, so the Task assignee was left as it is`,
      ],
    };
  }
  return current === user.id ? echo : change;
};

const list = (items: string[]): string => items.join(" and ");

/**
 * The event moved the issue to a state AgencyOS has no status for: that
 * change, mapped on its own, is a conflict.
 */
const movedToUnmappedState = (event: LinearIssueUpdateEvent, task: Task): boolean =>
  Object.hasOwn(event.updatedFrom, "stateId") &&
  mapLinearIssueUpdate({ ...event, updatedFrom: { stateId: event.updatedFrom.stateId } }, task).conflicts.length > 0;

/**
 * Applies a Linear issue update to its Task through the repository, never the
 * Task service, so the change is not mirrored back to Linear. A status it
 * applies keeps nothing for Linear: the report can be older than what Linear
 * holds, so the next push to Linear sends the Task's status again. A state
 * AgencyOS has no status for (canceled, backlog, triage, duplicate) is logged
 * as a conflict and held for Linear while the Task is still linked to the
 * issue that reported it, its status is still the one read before Linear was
 * asked anything, and no push to Linear has finished since, so later pushes
 * to Linear leave that state as it is until the Task's status changes. Throws
 * LinearAssigneeCheckDeferredError when Linear could not be asked for now.
 * Once the Task holds a change, the result is returned even when its sync log
 * entry could not be written; a non-empty `patch` says the Task was changed.
 */
export const applyLinearIssueUpdate = async (
  deps: ApplyLinearWebhookDeps,
): Promise<ApplyLinearWebhookResult> => {
  const { event, task, tasks, syncLogs } = deps;
  // Read before Linear is asked about the assignee, so the hold below is
  // refused when the Task's status changes meanwhile, even to and back, or a
  // push to Linear finishes meanwhile.
  const seen = movedToUnmappedState(event, task)
    ? await tasks.getStatusRevision(task.tenantId, task.id, "linearIssueId")
    : null;
  const change = await dropAssigneeEcho(mapLinearIssueUpdate(event, task), deps);
  const conflicts = [...change.conflicts];
  let applied = Object.keys(change.patch);

  // Held before anything is applied or logged, so a hold that cannot be
  // written fails the event with nothing to undo, and Linear's resend holds
  // the state and logs the conflict once.
  if (seen !== null) await tasks.holdTrackerStatus(task.tenantId, task.id, "linearIssueId", event.data.id, seen);

  // The patch holds only the fields that changed in Linear, so an update
  // racing with this one on another field keeps its value.
  if (applied.length > 0) {
    const updated = await tasks.updateByTenantAndId(task.tenantId, task.id, change.patch);
    if (updated === null) {
      conflicts.push("The Task linked to this Linear issue no longer exists, so nothing was applied");
      applied = [];
    }
  }

  const outcome: ApplyLinearWebhookResult["outcome"] =
    conflicts.length > 0
      ? "conflict"
      : change.rejectedFields.length > 0
        ? "rejected-field"
        : applied.length > 0
          ? "success"
          : "unchanged";

  const sentences = [
    ...conflicts,
    ...(change.rejectedFields.length > 0
      ? [`Rejected Linear edits to AgencyOS-owned ${list(change.rejectedFields)}`]
      : []),
    ...(applied.length > 0 ? [`Applied Linear ${list(applied)} to the Task`] : []),
  ];
  const result = {
    outcome,
    taskId: task.id,
    patch: applied.length > 0 ? change.patch : {},
    rejectedFields: change.rejectedFields,
    message:
      sentences.length > 0
        ? sentences.map((sentence) => `${sentence}.`).join(" ")
        : "The Task already matches Linear.",
  };

  if (outcome === "unchanged") {
    // An echo of AgencyOS's own update, or a change to a field AgencyOS does not mirror.
    return result;
  }

  try {
    await syncLogs.append({
      tenantId: task.tenantId,
      taskId: task.id,
      linearIssueId: event.data.id,
      direction: "inbound",
      outcome,
      message: result.message,
      ...(change.rejectedFields.length > 0
        ? { rejectedFields: change.rejectedFields }
        : {}),
      details: {
        ...(event.data.identifier ? { identifier: event.data.identifier } : {}),
        patch: result.patch,
        linearStateType: event.data.state.type,
        ...(change.rejectedFields.includes("title")
          ? { attemptedTitle: event.data.title }
          : {}),
        ...(change.rejectedFields.includes("description")
          ? { attemptedDescription: event.data.description ?? "" }
          : {}),
      },
    });
  } catch (error) {
    // With nothing applied, Linear's resend finds the same outcome and logs it.
    if (applied.length === 0) throw error;
    // The Task holds the change, so a resend would find nothing to apply, log
    // or mirror: the lost entry must not fail the event. Only the class is
    // printed: a database error message can carry a connection string.
    console.error(
      `[linear-sync] could not record the ${outcome} sync log entry: ${
        error instanceof Error ? error.name : "unknown error"
      }`,
    );
  }
  return result;
};
