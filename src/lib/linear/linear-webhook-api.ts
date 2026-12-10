import { createHash } from "node:crypto";
import type { TaskMirror } from "@/lib/tasks/mirror-task";
import type { TaskRepository } from "@/lib/tasks/task-repository";
import type { WebhookEventKey } from "@/lib/webhooks/schemas";
import type { WebhookEventRepository } from "@/lib/webhooks/webhook-event-repository";
import {
  applyLinearIssueUpdate,
  LinearAssigneeCheckDeferredError,
  type ApplyLinearWebhookResult,
} from "./apply-linear-webhook";
import { verifyLinearWebhook } from "./linear-webhook-signature";
import {
  linearIssueUpdateEventSchema,
  linearWebhookEnvelopeSchema,
  type LinearIssueUpdateEvent,
} from "./linear-webhook-schemas";
import type { SyncLogRepository } from "./sync-log-repository";

// An Issue payload is a few kilobytes; Linear's own helper stops at 5 MiB.
export const LINEAR_WEBHOOK_MAX_BYTES = 1024 * 1024;

export type LinearWebhookRuntime = {
  tasks: TaskRepository;
  syncLogs: SyncLogRepository;
  events: WebhookEventRepository;
  /** The Linear user an AgencyOS assignee is mirrored to, through the Linear API. */
  findUserId: (name: string) => Promise<string | null>;
};

export type LinearWebhookOutcome =
  | ApplyLinearWebhookResult
  | { outcome: "ignored"; message: string }
  | { outcome: "duplicate"; taskId: string; message: string };

export type LinearWebhookApiResult =
  | { status: 200; body: LinearWebhookOutcome }
  | { status: 400 | 401 | 409 | 413 | 503; body: { error: string } };

type LinearWebhookInput = {
  /** The request body exactly as received; Linear signs these bytes. */
  rawBody: Uint8Array;
  signature: string | null;
  secret: string;
  now?: number;
  getRuntime: () => Promise<LinearWebhookRuntime>;
  /**
   * Mirrors a Task changed by this event to the other tracker, never back to
   * Linear. Called once the event is finished; never throws.
   */
  mirrorElsewhere?: TaskMirror;
};

const invalidPayload = {
  status: 400,
  body: { error: "Invalid webhook payload" },
} as const;

/**
 * The ledger key of one change to an issue, built only from signed fields.
 * createdAt is "the date and time that the action took place" and updatedFrom
 * holds the values the change replaced, so a resent copy of a change has the
 * same key while two changes made in the same millisecond do not.
 */
export const linearEventKey = (event: LinearIssueUpdateEvent): WebhookEventKey => {
  const change = createHash("sha256").update(JSON.stringify(event.updatedFrom)).digest("hex");
  return {
    provider: "linear",
    eventId: `issue:${event.data.id}:${event.createdAt}:${change}`,
  };
};

/**
 * Verifies, de-duplicates and applies one Linear webhook delivery. Storage is
 * reached only for a verified, fresh, well-formed Issue update. A thrown error,
 * or 503 when Linear could not be asked about the assignee for now, means the
 * event was not applied and Linear sends it again.
 */
export const handleLinearWebhook = async ({
  rawBody,
  signature,
  secret,
  now,
  getRuntime,
  mirrorElsewhere,
}: LinearWebhookInput): Promise<LinearWebhookApiResult> => {
  if (rawBody.byteLength > LINEAR_WEBHOOK_MAX_BYTES) {
    return { status: 413, body: { error: "Webhook payload too large" } };
  }

  const verified = verifyLinearWebhook({ rawBody, signature, secret, now });
  if (!verified.ok) {
    switch (verified.reason) {
      case "signature":
        return { status: 401, body: { error: "Invalid webhook signature" } };
      case "timestamp":
        return { status: 401, body: { error: "Stale webhook timestamp" } };
      case "body":
        return invalidPayload;
      default: {
        const _exhaustive: never = verified.reason;
        return _exhaustive;
      }
    }
  }

  const envelope = linearWebhookEnvelopeSchema.safeParse(verified.payload);
  if (!envelope.success) return invalidPayload;
  if (envelope.data.type !== "Issue" || envelope.data.action !== "update") {
    // Acknowledged so Linear does not retry, or disable the webhook, over events AgencyOS ignores.
    return {
      status: 200,
      body: { outcome: "ignored", message: "AgencyOS applies only Linear issue updates" },
    };
  }

  const parsed = linearIssueUpdateEventSchema.safeParse(verified.payload);
  if (!parsed.success) return invalidPayload;
  const event = parsed.data;

  const { tasks, syncLogs, events, findUserId } = await getRuntime();
  const task = await tasks.getByLinearIssueId(event.data.id);
  if (!task) {
    return {
      status: 200,
      body: { outcome: "ignored", message: "No AgencyOS task is linked to this Linear issue" },
    };
  }

  const key = linearEventKey(event);
  const claim = await events.start(key);
  if (claim.status === "finished") {
    return {
      status: 200,
      body: {
        outcome: "duplicate",
        taskId: task.id,
        message: "This Linear change was already applied",
      },
    };
  }
  if (claim.status === "in_progress") {
    return {
      status: 409,
      body: { error: "This Linear change is being applied by another delivery" },
    };
  }

  let result: ApplyLinearWebhookResult;
  try {
    // Read again under the claim, so the change is compared with the Task as it is now.
    const current = (await tasks.getByTenantAndId(task.tenantId, task.id)) ?? task;
    result = await applyLinearIssueUpdate({
      event,
      task: current,
      tasks,
      syncLogs,
      findUserId,
    });
  } catch (error) {
    // Linear sends the event again; give the claim up so that delivery can apply it.
    await events.release(key, claim.claimId).catch(() => undefined);
    if (error instanceof LinearAssigneeCheckDeferredError) {
      return {
        status: 503,
        body: { error: "Linear could not be asked about the assignee just now; send this change again" },
      };
    }
    throw error;
  }
  await events.finish(key, claim.claimId);
  if (mirrorElsewhere && Object.keys(result.patch).length > 0) {
    const changed = await tasks.getByTenantAndId(task.tenantId, task.id).catch(() => null);
    if (changed) await mirrorElsewhere(changed).catch(() => undefined);
  }
  return { status: 200, body: result };
};
