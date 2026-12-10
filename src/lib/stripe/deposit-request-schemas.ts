import { z } from "zod";

// Stripe charges whole cents, and a fraction of a cent cannot be converted
// exactly. 19.99 * 100 is not exactly 1999, so compare the round trip.
const isWholeCents = (amount: number): boolean =>
  Math.round(amount * 100) / 100 === amount;

/** A Deposit amount in US dollars. */
export const depositAmountSchema = z
  .number()
  .positive("Deposit amount must be positive")
  .refine(isWholeCents, "Deposit amount must be in whole cents");

export const depositRequestStatusSchema = z.enum(["open", "paid"]);

/**
 * The Checkout link AgencyOS created for an approved Deposit, and what the
 * Stripe webhook will credit: the amount here, never the amount in the event.
 */
export const depositRequestSchema = z.object({
  id: z.string().min(1),
  tenantId: z.string().min(1),
  projectId: z.string().min(1),
  gateId: z.string().min(1),
  sessionId: z.string().min(1),
  url: z.string().min(1),
  amount: depositAmountSchema,
  currency: z.literal("usd"),
  status: depositRequestStatusSchema,
  createdAt: z.string().min(1),
});

export const depositRequestCreateRecordSchema = depositRequestSchema.omit({
  id: true,
  status: true,
  createdAt: true,
});

export type DepositRequestStatus = z.infer<typeof depositRequestStatusSchema>;
export type DepositRequest = z.infer<typeof depositRequestSchema>;
