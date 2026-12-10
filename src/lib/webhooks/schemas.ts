import { z } from "zod";

export const webhookProviderSchema = z.enum(["linear", "monday", "stripe"]);

export const webhookEventStatusSchema = z.enum(["started", "finished"]);

/** The provider's own id for one event; it must come from the signed payload. */
export const webhookEventKeySchema = z.object({
  provider: webhookProviderSchema,
  eventId: z.string().min(1).max(256),
});

export type WebhookProvider = z.infer<typeof webhookProviderSchema>;
export type WebhookEventStatus = z.infer<typeof webhookEventStatusSchema>;
export type WebhookEventKey = z.infer<typeof webhookEventKeySchema>;
