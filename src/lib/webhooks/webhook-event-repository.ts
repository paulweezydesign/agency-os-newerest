import { randomUUID } from "node:crypto";
import {
  webhookEventKeySchema,
  type WebhookEventKey,
  type WebhookEventStatus,
} from "./schemas";

/**
 * The webhook event ledger. Each provider event moves from started to
 * finished, so a delivery that arrives again after it was applied changes
 * nothing, and one that was started but never finished can be applied again.
 */

export type WebhookEventClaim =
  /** The first delivery, or a retry of one that never finished: apply it, then finish it. */
  | { status: "started"; claimId: string }
  /** Already applied: acknowledge it and change nothing. */
  | { status: "finished" }
  /** Another delivery is applying it right now: ask the provider to send it again later. */
  | { status: "in_progress" };

export type WebhookEventRecord = WebhookEventKey & {
  status: WebhookEventStatus;
  attempts: number;
  startedAt: string;
  finishedAt?: string;
};

export type WebhookEventRepository = {
  start: (key: WebhookEventKey) => Promise<WebhookEventClaim>;
  /** Records the claimed event as applied. False when the claim was given up or taken over. */
  finish: (key: WebhookEventKey, claimId: string) => Promise<boolean>;
  /** Gives up a claim after a failed apply, so the provider's next delivery can apply the event. */
  release: (key: WebhookEventKey, claimId: string) => Promise<void>;
  get: (key: WebhookEventKey) => Promise<WebhookEventRecord | null>;
};

export type WebhookEventRepositoryOptions = {
  now?: () => Date;
  /** How long a started event stays claimed before another delivery may take it over. */
  claimTimeoutMs?: number;
};

// Longer than a delivery runs. The longest waits on a tracker: Linear's
// assignee lookup, like Monday.com's item read, is a query sent up to three
// times with a 10-second deadline each plus the waits between them, about
// 40 seconds in all (src/lib/integrations/http.ts). A change logged as
// anything but a success then posts one Slack notice, sent once with the same
// deadline: about 50 seconds. That is past the 5 seconds Linear waits for an
// answer, but under this lease and under the first resend, which both trackers
// send after 1 minute:
// https://linear.app/developers/webhooks
// https://developer.monday.com/api-reference/reference/webhooks#retry-policy
export const WEBHOOK_EVENT_CLAIM_TIMEOUT_MS = 60_000;

/** The key when it is well formed, otherwise null. */
export const readWebhookEventKey = (key: WebhookEventKey): WebhookEventKey | null => {
  const parsed = webhookEventKeySchema.safeParse(key);
  return parsed.success ? parsed.data : null;
};

/** The key, or an error for a caller that passed something no provider sends. */
export const requireWebhookEventKey = (key: WebhookEventKey): WebhookEventKey =>
  webhookEventKeySchema.parse(key);

type StoredEvent = WebhookEventRecord & { claimId: string };

const toRecord = ({ claimId: _claimId, ...record }: StoredEvent): WebhookEventRecord =>
  record;

export const createInMemoryWebhookEventRepository = (
  options: WebhookEventRepositoryOptions = {},
): WebhookEventRepository => {
  const now = options.now ?? (() => new Date());
  const claimTimeoutMs = options.claimTimeoutMs ?? WEBHOOK_EVENT_CLAIM_TIMEOUT_MS;
  const events = new Map<string, StoredEvent>();
  const keyOf = ({ provider, eventId }: WebhookEventKey) => `${provider}\u0000${eventId}`;

  return {
    start: async (input) => {
      const key = requireWebhookEventKey(input);
      const at = now();
      const current = events.get(keyOf(key));

      if (current?.status === "finished") {
        return { status: "finished" };
      }
      if (
        current !== undefined &&
        Date.parse(current.startedAt) > at.getTime() - claimTimeoutMs
      ) {
        return { status: "in_progress" };
      }

      const claimId = randomUUID();
      events.set(keyOf(key), {
        ...key,
        status: "started",
        attempts: (current?.attempts ?? 0) + 1,
        startedAt: at.toISOString(),
        claimId,
      });
      return { status: "started", claimId };
    },
    finish: async (input, claimId) => {
      const key = readWebhookEventKey(input);
      const current = key ? events.get(keyOf(key)) : undefined;
      if (current?.status !== "started" || current.claimId !== claimId) {
        return false;
      }
      events.set(keyOf(current), {
        ...current,
        status: "finished",
        finishedAt: now().toISOString(),
      });
      return true;
    },
    release: async (input, claimId) => {
      const key = readWebhookEventKey(input);
      const current = key ? events.get(keyOf(key)) : undefined;
      if (current?.status === "started" && current.claimId === claimId) {
        events.delete(keyOf(current));
      }
    },
    get: async (input) => {
      const key = readWebhookEventKey(input);
      const current = key ? events.get(keyOf(key)) : undefined;
      return current ? toRecord(current) : null;
    },
  };
};
