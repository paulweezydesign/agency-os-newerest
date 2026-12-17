import { createHash } from "node:crypto";
import type { TaskMirror } from "@/lib/tasks/mirror-task";
import type { TaskRepository } from "@/lib/tasks/task-repository";
import type { WebhookEventKey } from "@/lib/webhooks/schemas";
import type { WebhookEventRepository } from "@/lib/webhooks/webhook-event-repository";
import {
  applyLinearIssueUpdate,
  LINEAR_ISSUE_NOT_LINKED,
  LinearAssigneeCheckDeferredError,
  LinearPushUnderWayError,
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

// While a push of the Task to Linear is under way, a delivery tries again up
// to LINEAR_PUSH_WAITS times, LINEAR_PUSH_WAIT_MS apart, then answers 503.
// Linear stops waiting for an answer after 5 seconds, and a push normally
// ends within a second of Linear's answer to it.
// https://linear.app/developers/webhooks
export const LINEAR_PUSH_WAIT_MS = 250;
export const LINEAR_PUSH_WAITS = 8;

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
   * Linear. Called once the Task holds the change, whether or not the event
   * could then be marked finished; never throws.
   */
  mirrorElsewhere?: TaskMirror;
  /** Waits between tries while a push of the Task to Linear is under way. */
  sleep?: (ms: number) => Promise<void>;
};

const wait = (ms: number) =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, ms);
  });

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
 * reached only for a verified, fresh, well-formed Issue update. While a push
 * of the Task to Linear is under way, the delivery reads the Task again and
 * tries again, up to LINEAR_PUSH_WAITS times, so a report of that push is
 * judged by the version the push keeps; it does not wait once it has asked
 * Linear's users query, which it asks at most once. After a thrown error, or
 * 503 when Linear could not be asked about the assignee for now or the push
 * is still under way, Linear sends the event again, and that delivery applies
 * it unless the Task already holds the change or the change is no newer than
 * AgencyOS's last push. A sync log entry that cannot be written for a change
 * the Task holds does not fail the delivery. The Task holds the change after
 * a thrown error in two cases, and in both the resend finds nothing to apply.
 * When the event could not be marked finished, the change is mirrored to the
 * other tracker before the error is thrown. When the update was stored but
 * reported as failed, nothing is mirrored, and the other tracker catches up
 * on the Task's next save.
 */
export const handleLinearWebhook = async ({
  rawBody,
  signature,
  secret,
  now,
  getRuntime,
  mirrorElsewhere,
  sleep = wait,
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
    return { status: 200, body: { outcome: "ignored", message: LINEAR_ISSUE_NOT_LINKED } };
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

  let current = task;
  let result: ApplyLinearWebhookResult;
  // The users query can take about 40 seconds and the event's claim lasts
  // 60, so a delivery asks it once: one that finds a push under way after
  // asking answers 503 at once.
  let askedLinear = false;
  const findUserIdOnce = (name: string) => {
    askedLinear = true;
    return findUserId(name);
  };
  try {
    for (let waits = 0; ; waits += 1) {
      try {
        // Read again under the claim, so the change is compared with the Task as it is now.
        current = (await tasks.getByTenantAndId(task.tenantId, task.id)) ?? task;
        result = await applyLinearIssueUpdate({
          event,
          task: current,
          tasks,
          syncLogs,
          findUserId: findUserIdOnce,
        });
        break;
      } catch (error) {
        if (!(error instanceof LinearPushUnderWayError) || askedLinear || waits === LINEAR_PUSH_WAITS) throw error;
      }
      await sleep(LINEAR_PUSH_WAIT_MS);
    }
  } catch (error) {
    // Linear sends the event again; give the claim up so that delivery can apply it.
    await events.release(key, claim.claimId).catch(() => undefined);
    if (error instanceof LinearAssigneeCheckDeferredError) {
      return {
        status: 503,
        body: { error: "Linear could not be asked about the assignee just now; send this change again" },
      };
    }
    if (error instanceof LinearPushUnderWayError) {
      return {
        status: 503,
        body: { error: "A push of this Task to Linear is under way; send this change again" },
      };
    }
    throw error;
  }
  const { patch } = result;
  const mirrorChange = async (): Promise<void> => {
    if (!mirrorElsewhere || Object.keys(patch).length === 0) return;
    // When the Task cannot be read again, the copy read under the claim is
    // mirrored with the applied change on top. A Task that is gone (null) is
    // not mirrored.
    const changed = await tasks
      .getByTenantAndId(task.tenantId, task.id)
      .catch(() => ({ ...current, ...patch }));
    if (changed) await mirrorElsewhere(changed);
  };
  try {
    await events.finish(key, claim.claimId);
  } finally {
    // No resend makes up for a mirror skipped here. A finished event is a
    // duplicate. One that could not be marked finished is refused while its
    // claim is held and applied again once it lapses, when the Task already
    // holds the change, so the patch is empty. The change is therefore
    // mirrored on both paths, once, and the ledger's error is still thrown:
    // nothing the mirror throws may take its place.
    await mirrorChange().catch(() => undefined);
  }
  return { status: 200, body: result };
};
