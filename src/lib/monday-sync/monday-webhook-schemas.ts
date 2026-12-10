import { z } from "zod";

/**
 * The parts of a Monday.com board webhook that AgencyOS reads:
 * https://developer.monday.com/api-reference/reference/webhooks#url-verification
 * https://developer.monday.com/api-reference/reference/webhooks#sample-payload-for-webhook-events
 */

/** Sent once when the webhook is created; the token is echoed back. */
export const mondayChallengeSchema = z.strictObject({
  challenge: z.string().min(1).max(512),
});

/** Every event delivery carries `event` with its type; type and column decide whether AgencyOS acts on it. */
export const mondayWebhookEnvelopeSchema = z.object({
  event: z.object({
    type: z.string(),
    columnId: z.string().optional(),
    value: z.unknown().optional(),
  }),
});

// Board and item ids arrive as JSON numbers, such as 1772099344.
const mondayIdSchema = z
  .union([
    z.number().int().positive().refine(Number.isSafeInteger),
    z.string().regex(/^[1-9][0-9]{0,19}$/),
  ])
  .transform(String);

export const mondayItemEventSchema = z.object({
  event: z.object({
    type: z.string().regex(/^[a-z_]{1,64}$/),
    boardId: mondayIdSchema,
    pulseId: mondayIdSchema,
    // Column ids are lower-case letters, digits and underscores, such as status or text_mkq1a2b3.
    columnId: z.string().regex(/^[a-z0-9_]{1,64}$/).optional(),
    value: z.unknown().optional(),
    previousValue: z.unknown().optional(),
    // The id of the change that fired the webhook, such as "504b2eb76c80f672a18f892c0f700e41".
    triggerUuid: z.string().regex(/^[A-Za-z0-9-]{1,64}$/),
  }),
});

export type MondayItemEvent = z.infer<typeof mondayItemEventSchema>["event"];
