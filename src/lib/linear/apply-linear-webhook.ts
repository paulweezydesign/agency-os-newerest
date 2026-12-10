import type { Task } from "@/lib/tasks/schemas";
import type { TaskRepository } from "@/lib/tasks/task-repository";
import type { LinearIssueUpdateEvent } from "./linear-webhook-schemas";
import { mapLinearIssueUpdate, type LinearInboundPatch } from "./map-task";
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
};

const list = (items: string[]): string => items.join(" and ");

/**
 * Applies a Linear issue update to its Task through the repository, never the
 * Task service, so the change is not mirrored back to Linear.
 */
export const applyLinearIssueUpdate = async ({
  event,
  task,
  tasks,
  syncLogs,
}: ApplyLinearWebhookDeps): Promise<ApplyLinearWebhookResult> => {
  const change = mapLinearIssueUpdate(event, task);
  const conflicts = [...change.conflicts];
  let applied = Object.keys(change.patch);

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
  return result;
};
