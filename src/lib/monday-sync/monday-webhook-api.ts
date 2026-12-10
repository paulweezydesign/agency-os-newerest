import type { TaskMirror } from "@/lib/tasks/mirror-task";
import type { TaskRepository } from "@/lib/tasks/task-repository";
import type { WebhookEventKey } from "@/lib/webhooks/schemas";
import type { WebhookEventRepository } from "@/lib/webhooks/webhook-event-repository";
import {
  applyMondayWebhook,
  MondayItemReadDeferredError,
  type ApplyMondayWebhookResult,
} from "./apply-monday-webhook";
import { mondayFieldChange, type MondayBoardMapping } from "./map-task";
import type { MondayItemSnapshot } from "./monday-client";
import {
  mondayChallengeSchema,
  mondayItemEventSchema,
  mondayWebhookEnvelopeSchema,
  type MondayItemEvent,
} from "./monday-webhook-schemas";
import { verifyMondayWebhookToken } from "./monday-webhook-signature";
import type { SyncLogRepository } from "./sync-log-repository";

// A column change is about a kilobyte; a long text value adds at most a few.
export const MONDAY_WEBHOOK_MAX_BYTES = 256 * 1024;

// The only unsigned request answered is the URL challenge, a short random token.
const UNSIGNED_MAX_BYTES = 1024;

export type MondayWebhookRuntime = {
  tasks: TaskRepository;
  syncLogs: SyncLogRepository;
  events: WebhookEventRepository;
  /** Reads an item through the Monday.com API. */
  readItem: (itemId: string) => Promise<MondayItemSnapshot>;
};

export type MondayWebhookOutcome =
  | ApplyMondayWebhookResult
  | { outcome: "ignored"; message: string }
  | { outcome: "duplicate"; taskId: string; message: string };

export type MondayWebhookApiResult =
  | { status: 200; body: MondayWebhookOutcome | { challenge: string } }
  | { status: 400 | 401 | 409 | 413 | 503; body: { error: string } };

type MondayWebhookInput = {
  /** The request body exactly as received. */
  rawBody: Uint8Array;
  authorization: string | null;
  secret: string;
  /** The URL the request was sent to; the token's `aud` must name it. */
  endpoint: string;
  board: MondayBoardMapping;
  now?: number;
  getRuntime: () => Promise<MondayWebhookRuntime>;
  /**
   * Mirrors a Task changed by this event to the other tracker, never back to
   * Monday.com. Called once the event is finished; never throws.
   */
  mirrorElsewhere?: TaskMirror;
};

const invalidPayload = {
  status: 400,
  body: { error: "Invalid webhook payload" },
} as const;

const ignored = (message: string): MondayWebhookApiResult => ({
  status: 200,
  body: { outcome: "ignored", message },
});

const parseJson = (rawBody: Uint8Array): { ok: true; value: unknown } | { ok: false } => {
  try {
    return {
      ok: true,
      value: JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(rawBody)),
    };
  } catch {
    return { ok: false };
  }
};

const readChallenge = (rawBody: Uint8Array): string | null => {
  const json = parseJson(rawBody);
  if (!json.ok) return null;
  const parsed = mondayChallengeSchema.safeParse(json.value);
  return parsed.success ? parsed.data.challenge : null;
};

/**
 * The ledger key of one change to one item. Monday.com signs no part of the
 * body, so the key is built from the event's own fields: triggerUuid names
 * the change, and the item, type and column keep two fields that one change
 * touched apart. A retry of the delivery carries the same values.
 */
export const mondayEventKey = (event: MondayItemEvent): WebhookEventKey => ({
  provider: "monday",
  eventId: `item:${event.pulseId}:${event.type}:${event.columnId ?? "-"}:${event.triggerUuid}`,
});

/**
 * Verifies, de-duplicates and applies one Monday.com webhook delivery.
 * Storage is reached only for a signed, unexpired, well-formed change to a
 * mirrored field of an item on the mirrored board. A thrown error, or 503
 * when the item could not be read for now, means the event was not applied
 * and Monday.com sends it again.
 */
export const handleMondayWebhook = async ({
  rawBody,
  authorization,
  secret,
  endpoint,
  board,
  now,
  getRuntime,
  mirrorElsewhere,
}: MondayWebhookInput): Promise<MondayWebhookApiResult> => {
  if (rawBody.byteLength > MONDAY_WEBHOOK_MAX_BYTES) {
    return { status: 413, body: { error: "Webhook payload too large" } };
  }

  const verified = verifyMondayWebhookToken({ authorization, secret, endpoint, now });
  if (!verified.ok) {
    switch (verified.reason) {
      case "missing": {
        // Monday.com sends the URL challenge when the webhook is created and
        // does not document that it is signed. Echoing it changes nothing.
        // https://developer.monday.com/api-reference/reference/webhooks#url-verification
        const challenge =
          rawBody.byteLength <= UNSIGNED_MAX_BYTES ? readChallenge(rawBody) : null;
        return challenge === null
          ? { status: 401, body: { error: "Unsigned webhook request" } }
          : { status: 200, body: { challenge } };
      }
      case "signature":
        return { status: 401, body: { error: "Invalid webhook signature" } };
      case "expired":
        return { status: 401, body: { error: "Stale webhook token" } };
      case "audience":
        return { status: 401, body: { error: "Webhook token was issued for another address" } };
      default: {
        const _exhaustive: never = verified.reason;
        return _exhaustive;
      }
    }
  }

  const json = parseJson(rawBody);
  if (!json.ok) return invalidPayload;
  const challenge = mondayChallengeSchema.safeParse(json.value);
  if (challenge.success) {
    return { status: 200, body: { challenge: challenge.data.challenge } };
  }

  const envelope = mondayWebhookEnvelopeSchema.safeParse(json.value);
  if (!envelope.success) return invalidPayload;
  const change = mondayFieldChange(envelope.data.event, board);
  if (change === null) {
    // Acknowledged so Monday.com does not retry events AgencyOS does not mirror.
    return ignored("AgencyOS applies only status, assignee, title and description changes");
  }

  const parsed = mondayItemEventSchema.safeParse(json.value);
  if (!parsed.success) return invalidPayload;
  const event = parsed.data.event;
  if (event.boardId !== board.boardId) {
    return ignored("AgencyOS mirrors only the board in MONDAY_BOARD_ID");
  }

  const { tasks, syncLogs, events, readItem } = await getRuntime();
  const task = await tasks.getByMondayItemId(event.pulseId);
  if (!task) {
    return ignored("No AgencyOS task is linked to this Monday.com item");
  }

  const key = mondayEventKey(event);
  const claim = await events.start(key);
  if (claim.status === "finished") {
    return {
      status: 200,
      body: {
        outcome: "duplicate",
        taskId: task.id,
        message: "This Monday.com change was already applied",
      },
    };
  }
  if (claim.status === "in_progress") {
    return {
      status: 409,
      body: { error: "This Monday.com change is being applied by another delivery" },
    };
  }

  let result: ApplyMondayWebhookResult;
  try {
    // Read again under the claim, so the change is compared with the Task as it is now.
    const current = (await tasks.getByTenantAndId(task.tenantId, task.id)) ?? task;
    result = await applyMondayWebhook({
      event,
      change,
      task: current,
      tasks,
      syncLogs,
      readItem,
    });
  } catch (error) {
    // Monday.com sends the event again; give the claim up so that delivery can apply it.
    await events.release(key, claim.claimId).catch(() => undefined);
    if (error instanceof MondayItemReadDeferredError) {
      return {
        status: 503,
        body: { error: "Monday.com could not be read just now; send this change again" },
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
