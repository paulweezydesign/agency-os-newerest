import {
  findIntegrationError,
  type IntegrationError,
} from "@/lib/integrations/errors";
import { sanitizeProviderText } from "@/lib/integrations/http";
import {
  isAcceptedTrackerAssignee,
  type Task,
  type TaskStatus,
} from "@/lib/tasks/schemas";
import type { TaskRepository } from "@/lib/tasks/task-repository";
import {
  mirroredDescription,
  mirroredTitle,
  mondayStatusToAgency,
  type MondayFieldChange,
} from "./map-task";
import type { MondayItemSnapshot } from "./monday-client";
import type { MondayItemEvent } from "./monday-webhook-schemas";
import type { SyncLogRepository } from "./sync-log-repository";

export type MondayInboundPatch = {
  status?: TaskStatus;
  assignee?: string | null;
};

export type ApplyMondayWebhookResult = {
  outcome: "success" | "conflict" | "rejected-field" | "unchanged" | "error";
  taskId: string;
  patch: MondayInboundPatch;
  rejectedFields: Array<"title" | "description">;
  message: string;
};

export type ApplyMondayWebhookDeps = {
  event: MondayItemEvent;
  change: MondayFieldChange;
  task: Task;
  tasks: TaskRepository;
  syncLogs: SyncLogRepository;
  /** Reads the item through the Monday.com API. */
  readItem: (itemId: string) => Promise<MondayItemSnapshot>;
};

/**
 * The item could not be read for a reason that may pass: Monday.com answered
 * 5xx or 429, or did not answer. Nothing was applied or logged; answer so
 * that Monday.com sends the event again, which it does once a minute for 30
 * minutes: https://developer.monday.com/api-reference/reference/webhooks#retry-policy
 */
export class MondayItemReadDeferredError extends Error {
  constructor(cause: IntegrationError) {
    super(`AgencyOS could not read the Monday.com item yet: ${cause.message}`, { cause });
    this.name = "MondayItemReadDeferredError";
  }
}

const mayPassOnRetry = (error: IntegrationError): boolean =>
  error.retryable ||
  error.status === 408 ||
  error.status === 429 ||
  (error.status !== undefined && error.status >= 500);

type InboundChange = {
  patch: MondayInboundPatch;
  rejectedFields: Array<"title" | "description">;
  conflicts: string[];
  details: Record<string, unknown>;
  /** The item's label is blank or one AgencyOS has no equivalent for, such as Stuck. */
  unmappedStatus: boolean;
};

const list = (items: string[]): string => items.join(" and ");

const sameText = (left: string | null, right: string | null): boolean =>
  (left?.trim() || null) === (right?.trim() || null);

/**
 * What the event means for its Task, judged on the one field it is about.
 * Monday.com does not sign the body, so the new value is read from the item
 * through the API: a forged or replayed event can only bring the Task in line
 * with what Monday.com really holds.
 */
const readChange = async (
  { event, change, task, readItem }: ApplyMondayWebhookDeps,
): Promise<InboundChange> => {
  const result: InboundChange = {
    patch: {},
    rejectedFields: [],
    conflicts: [],
    details: {},
    unmappedStatus: false,
  };

  const item = await readItem(event.pulseId);
  switch (change.field) {
    case "status": {
      const label = item.statusLabel === null ? null : sanitizeProviderText(item.statusLabel);
      result.details.mondayStatusLabel = label;
      if (item.status === null) {
        result.unmappedStatus = true;
        result.conflicts.push(
          `Monday.com status "${label ?? ""}" has no AgencyOS equivalent, so the Task status was left as it is`,
        );
        break;
      }
      const status = mondayStatusToAgency(item.status);
      if (status !== task.status) {
        result.patch.status = status;
      }
      break;
    }
    case "assignee":
      if (sameText(item.assignee, task.assignee)) break;
      if (item.assignee !== null && !isAcceptedTrackerAssignee(item.assignee)) {
        result.conflicts.push(
          "The Monday.com assignee is not a single-line name or email of at most 254 characters, so the Task assignee was left as it is",
        );
        break;
      }
      result.patch.assignee = item.assignee;
      break;
    case "description":
      // Monday.com holds the description shortened to its limit.
      if (!sameText(item.description, mirroredDescription(task.description))) {
        result.rejectedFields.push("description");
        result.details.attemptedDescription = item.description;
      }
      break;
    case "title":
      if (!sameText(item.title, mirroredTitle(task.title))) {
        result.rejectedFields.push("title");
        result.details.attemptedTitle = item.title;
      }
      break;
    default: {
      const _exhaustive: never = change;
      return _exhaustive;
    }
  }
  return result;
};

/**
 * Applies one Monday.com item event to its Task through the repository, never
 * the Task service, so the change is not mirrored back to Monday.com. A status
 * it applies keeps nothing for Monday.com: the item can have changed again
 * before its read answered, so the next push to Monday.com sends the Task's
 * status again. A label AgencyOS has no equivalent for (such as Stuck, or a
 * blank one) is logged as a conflict and held for Monday.com while the Task is
 * still linked to that item (a read of a deleted item can still answer, and
 * a push may have replaced it with a new one), its status is still the one
 * read before the item, and no push to Monday.com has finished since, so
 * later pushes to Monday.com leave that label as it is until the Task's
 * status changes. Safe to repeat: a field AgencyOS already holds is left out
 * of the patch. Throws
 * MondayItemReadDeferredError when the item could not be read for now. Once
 * the Task holds a change, the result is returned even when its sync log
 * entry could not be written; a non-empty `patch` says the Task was changed.
 */
export const applyMondayWebhook = async (
  deps: ApplyMondayWebhookDeps,
): Promise<ApplyMondayWebhookResult> => {
  const { event, change, task, tasks, syncLogs } = deps;
  const entry = {
    tenantId: task.tenantId,
    taskId: task.id,
    mondayItemId: event.pulseId,
    direction: "inbound" as const,
  };

  // Read before the item, so the hold below is refused when the Task's status
  // changes while the item is read, even to and back, or a push to Monday.com
  // finishes meanwhile: it may have landed after the read.
  const seen =
    change.field === "status" ? await tasks.getStatusRevision(task.tenantId, task.id, "mondayItemId") : null;
  let inbound: InboundChange;
  try {
    inbound = await readChange(deps);
  } catch (error) {
    const integrationError = findIntegrationError(error);
    if (integrationError !== null && mayPassOnRetry(integrationError)) {
      // Logged once it fails for good, not on every one of Monday.com's retries.
      throw new MondayItemReadDeferredError(integrationError);
    }
    const message = `Monday.com changed the ${change.field} of item ${event.pulseId}, but AgencyOS could not read the item, so the Task was left as it is: ${
      integrationError?.message ?? "an unexpected error stopped the read."
    }`;
    await syncLogs.append({
      ...entry,
      outcome: "error",
      message,
      details: {
        eventType: event.type,
        ...(event.columnId ? { columnId: event.columnId } : {}),
        ...(integrationError
          ? { outcome: integrationError.outcome }
          : { error: error instanceof Error ? error.name : "unknown error" }),
      },
    });
    return { outcome: "error", taskId: task.id, patch: {}, rejectedFields: [], message };
  }

  const conflicts = [...inbound.conflicts];
  let applied = Object.keys(inbound.patch);
  // Held before the conflict is logged, so a hold that cannot be written fails
  // the event with nothing logged, and Monday.com's retry holds the label and
  // logs the conflict once.
  if (inbound.unmappedStatus && seen !== null) {
    await tasks.holdTrackerStatus(task.tenantId, task.id, "mondayItemId", event.pulseId, seen);
  }
  // The patch holds only the field this event changed, so an update racing
  // with this one on another field keeps its value.
  if (applied.length > 0) {
    const updated = await tasks.updateByTenantAndId(task.tenantId, task.id, inbound.patch);
    if (updated === null) {
      conflicts.push(
        "The Task linked to this Monday.com item no longer exists, so nothing was applied",
      );
      applied = [];
    }
  }

  const outcome: ApplyMondayWebhookResult["outcome"] =
    conflicts.length > 0
      ? "conflict"
      : inbound.rejectedFields.length > 0
        ? "rejected-field"
        : applied.length > 0
          ? "success"
          : "unchanged";

  const sentences = [
    ...conflicts,
    ...(inbound.rejectedFields.length > 0
      ? [`Rejected Monday.com edits to AgencyOS-owned ${list(inbound.rejectedFields)}`]
      : []),
    ...(applied.length > 0 ? [`Applied Monday.com ${list(applied)} to the Task`] : []),
  ];
  const result: ApplyMondayWebhookResult = {
    outcome,
    taskId: task.id,
    patch: applied.length > 0 ? inbound.patch : {},
    rejectedFields: inbound.rejectedFields,
    message:
      sentences.length > 0
        ? sentences.map((sentence) => `${sentence}.`).join(" ")
        : "The Task already matches Monday.com.",
  };

  if (outcome === "unchanged") {
    // An echo of AgencyOS's own update, or a value AgencyOS already holds.
    return result;
  }

  try {
    await syncLogs.append({
      ...entry,
      outcome,
      message: result.message,
      ...(inbound.rejectedFields.length > 0
        ? { rejectedFields: inbound.rejectedFields }
        : {}),
      details: {
        eventType: event.type,
        ...(event.columnId ? { columnId: event.columnId } : {}),
        patch: result.patch,
        ...inbound.details,
      },
    });
  } catch (error) {
    // With nothing applied, Monday.com's retry finds the same outcome and logs it.
    if (applied.length === 0) throw error;
    // The Task holds the change, so a retry would find nothing to apply, log
    // or mirror: the lost entry must not fail the event. Only the class is
    // printed: a database error message can carry a connection string.
    console.error(
      `[monday-sync] could not record the ${outcome} sync log entry: ${
        error instanceof Error ? error.name : "unknown error"
      }`,
    );
  }
  return result;
};
