import {
  findIntegrationError,
  type IntegrationError,
} from "@/lib/integrations/errors";
import { sanitizeProviderText } from "@/lib/integrations/http";
import type { Task } from "@/lib/tasks/schemas";
import type { LinearReport, TaskRepository, TaskStatusRevision } from "@/lib/tasks/task-repository";
import { readLinearTimestamp } from "./linear-timestamp";
import type { LinearIssueUpdateEvent } from "./linear-webhook-schemas";
import {
  mapLinearIssueUpdate,
  type LinearInboundChange,
  type LinearInboundPatch,
} from "./map-task";
import type { SyncLogRepository } from "./sync-log-repository";

export type ApplyLinearWebhookResult = {
  outcome: "success" | "conflict" | "rejected-field" | "unchanged" | "ignored";
  taskId: string;
  patch: LinearInboundPatch;
  rejectedFields: Array<"title" | "description">;
  message: string;
};

export const LINEAR_ISSUE_NOT_LINKED = "No AgencyOS task is linked to this Linear issue";
const NOT_NEWER =
  "This Linear change is no newer than the issue as AgencyOS last pushed it, so the Task was left as it is.";
const OVERTAKEN =
  "A push from AgencyOS landed in Linear after this change, so it was not applied, and Linear may no longer hold that status.";
const ALREADY_MATCHES = "The Task already matches Linear.";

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

/**
 * A push of the Task to Linear is under way, or was when the report's write
 * landed, so the report may be its own, sent before the push saved the
 * version Linear answered it with. Nothing was applied, held or logged; try
 * again, or answer so that Linear sends the event again once the push is
 * done: https://linear.app/developers/webhooks
 */
export class LinearPushUnderWayError extends Error {
  constructor() {
    super("A push of this Task to Linear is under way");
    this.name = "LinearPushUnderWayError";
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
 * The conflict the event makes when it moved the issue to a state AgencyOS
 * has no status for: that change, mapped on its own. Undefined otherwise.
 */
const unmappedStateConflict = (event: LinearIssueUpdateEvent, task: Task): string | undefined =>
  Object.hasOwn(event.updatedFrom, "stateId")
    ? mapLinearIssueUpdate({ ...event, updatedFrom: { stateId: event.updatedFrom.stateId } }, task).conflicts[0]
    : undefined;

const ignored = (task: Task, message: string): ApplyLinearWebhookResult => ({
  outcome: "ignored",
  taskId: task.id,
  patch: {},
  rejectedFields: [],
  message,
});

/** Why a Linear report cannot be written to its Task as stored now; null when it can. */
type Refusal = "gone" | "unlinked" | "not newer" | "push under way";

/** A refusal that ends the event: the Task is linked to another issue, or the report is not newer. */
const isFinal = (why: Refusal | null): why is "unlinked" | "not newer" => why === "unlinked" || why === "not newer";

/** Nothing a hold compares has moved since `seen` was read. */
const sameRevision = (now: TaskStatusRevision | null, seen: TaskStatusRevision): boolean =>
  now !== null &&
  now.status === seen.status &&
  now.statusRevision === seen.statusRevision &&
  now.keptRevision === seen.keptRevision;

/**
 * Applies a Linear issue update to its Task through the repository, never the
 * Task service, so the change is not mirrored back to Linear. A report the
 * Task already matches changes nothing and logs nothing. Any other is checked
 * against Linear's version of the issue that AgencyOS's last push kept: one
 * that is not newer describes the issue as AgencyOS pushed it, or older, and
 * is ignored without a sync log entry. Only a move to a state AgencyOS has no
 * status for, which no push sends, is still logged from such a report, as a
 * conflict that Linear may no longer hold, applying nothing; an event that is
 * applied again logs it again. While a push of the Task to Linear
 * holds its claim, a report throws LinearPushUnderWayError, since it may be
 * the report of that push, which has not kept its version yet; one that no
 * version can decide (it carries none, or the Task's assignee matches no
 * single Linear user, so no push of it keeps one) is applied at once, as
 * before versions. Every write a report makes is one compare-and-set on those
 * conditions, and on the Task still being linked to the issue that reported,
 * and it never moves the version: only a push does. A status it applies keeps
 * nothing for Linear: the report can be older than what Linear holds, so the
 * next push to Linear sends the Task's status again. A state AgencyOS has no
 * status for (canceled, backlog, triage, duplicate) is logged as a conflict
 * and held for Linear while the Task is still linked to the issue that
 * reported it, its status is still the one read before Linear was asked
 * anything, and no push to Linear has finished since, so later pushes to
 * Linear leave that state as it is until the Task's status changes; a hold
 * refused only by a push that has finished since throws
 * LinearPushUnderWayError, so it is tried again. Throws
 * LinearAssigneeCheckDeferredError when Linear could not be asked for now.
 * Once the Task holds a change, the result is returned even when its sync log
 * entry could not be written; a non-empty `patch` says the Task was changed.
 */
export const applyLinearIssueUpdate = async (
  deps: ApplyLinearWebhookDeps,
): Promise<ApplyLinearWebhookResult> => {
  const { event, task, tasks, syncLogs } = deps;
  // A push may have linked the Task to a new issue since the event found it.
  if (task.linearIssueId !== event.data.id) return ignored(task, LINEAR_ISSUE_NOT_LINKED);
  const mapped = mapLinearIssueUpdate(event, task);
  if (Object.keys(mapped.patch).length === 0 && mapped.conflicts.length === 0 && mapped.rejectedFields.length === 0) {
    // Nothing to write or log, so it need not wait for a push under way.
    return { outcome: "unchanged", taskId: task.id, patch: {}, rejectedFields: [], message: ALREADY_MATCHES };
  }

  const version = readLinearTimestamp(event.data.updatedAt) ?? null;
  // Only the version a push keeps tells its own report, and a push keeps
  // none for a report without a version or for an assignee no single Linear
  // user matches. Holding such a report back only sets it behind later
  // reports, so it does not wait for a push under way, as before versions.
  let waitsForPush = version !== null;
  const report = (): LinearReport => ({ record: event.data.id, version, waitsForPush, now: new Date() });
  const refusal = async (): Promise<Refusal | null> => {
    const state = await tasks.getLinearReportState(task.tenantId, task.id, new Date());
    if (state === null) return "gone";
    if (state.record !== event.data.id) return "unlinked";
    if (version !== null && state.seenAt !== null && state.seenAt.getTime() >= version.getTime()) return "not newer";
    waitsForPush = version !== null && !state.assigneeUnmatched;
    return state.pushLive && waitsForPush ? "push under way" : null;
  };
  const answer = async (why: "unlinked" | "not newer"): Promise<ApplyLinearWebhookResult> => {
    // No push sends a state AgencyOS has no status for, so a report of one is
    // never a push's own: a push that landed after it kept a newer version. An
    // entry that cannot be written fails the event, so Linear's resend logs it.
    const conflict = why === "not newer" ? unmappedStateConflict(event, task) : undefined;
    if (conflict !== undefined) {
      await syncLogs.append({
        tenantId: task.tenantId,
        taskId: task.id,
        linearIssueId: event.data.id,
        direction: "inbound",
        outcome: "conflict",
        message: `${conflict}. ${OVERTAKEN}`,
        details: {
          ...(event.data.identifier ? { identifier: event.data.identifier } : {}),
          patch: {},
          linearStateType: event.data.state.type,
        },
      });
    }
    return ignored(task, why === "unlinked" ? LINEAR_ISSUE_NOT_LINKED : NOT_NEWER);
  };

  // Decided before anything is read from Linear or written, so the report of
  // AgencyOS's own push asks Linear nothing. A Task that is gone goes on to
  // the conflict below.
  const early = await refusal();
  if (early === "push under way") throw new LinearPushUnderWayError();
  if (isFinal(early)) return answer(early);

  // Read before Linear is asked about the assignee, so the hold below is
  // refused when the Task's status changes meanwhile, even to and back, or a
  // push to Linear finishes meanwhile.
  const seen = unmappedStateConflict(event, task) !== undefined
    ? await tasks.getStatusRevision(task.tenantId, task.id, "linearIssueId")
    : null;
  const change = await dropAssigneeEcho(mapped, deps);
  const conflicts = [...change.conflicts];
  let applied = Object.keys(change.patch);

  // Held before anything is applied or logged, so a hold that cannot be
  // written fails the event with nothing to undo, and Linear's resend holds
  // the state and logs the conflict once. A hold the report's own conditions
  // refused ends the event as they say; one 31c's conditions refused (the
  // status or the revision kept for Linear moved) is logged as before. When
  // neither did, a push held a live claim as the hold landed and finished
  // before the refusal was read, keeping no newer version: try again.
  if (seen !== null) {
    const held = await tasks.holdTrackerStatus(task.tenantId, task.id, "linearIssueId", event.data.id, seen, {
      version,
      waitsForPush,
      now: new Date(),
    });
    if (!held) {
      const why = await refusal();
      if (why === "push under way") throw new LinearPushUnderWayError();
      if (isFinal(why)) return answer(why);
      if (why === null && sameRevision(await tasks.getStatusRevision(task.tenantId, task.id, "linearIssueId"), seen)) {
        throw new LinearPushUnderWayError();
      }
    }
  }

  // The patch holds only the fields that changed in Linear, so an update
  // racing with this one on another field keeps its value.
  if (applied.length > 0) {
    const updated = await tasks.updateByTenantAndId(task.tenantId, task.id, change.patch, report());
    if (updated === null) {
      const why = await refusal();
      if (isFinal(why)) return answer(why);
      // Otherwise a push was under way when the write landed: it still is,
      // or it has finished since without keeping a newer version.
      if (why !== "gone") throw new LinearPushUnderWayError();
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
    message: sentences.length > 0 ? sentences.map((sentence) => `${sentence}.`).join(" ") : ALREADY_MATCHES,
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
