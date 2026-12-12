import { z } from "zod";
import { STRIPE_MAX_AMOUNT_CENTS } from "./stripe-client";

// Stripe charges whole cents, and a fraction of a cent cannot be converted
// exactly. 19.99 * 100 is not exactly 1999, so compare the round trip.
const isWholeCents = (amount: number): boolean =>
  Math.round(amount * 100) / 100 === amount;

/** More than the Stripe adapter will send, so the Deposit could never be charged. */
export const exceedsStripeMaximum = (amount: number): boolean =>
  Math.round(amount * 100) > STRIPE_MAX_AMOUNT_CENTS;

export const DEPOSIT_TOO_LARGE_MESSAGE = `Deposit amount is more than Stripe can charge (${new Intl.NumberFormat(
  "en-US",
  { style: "currency", currency: "USD" },
).format(STRIPE_MAX_AMOUNT_CENTS / 100)})`;

/** A Deposit amount in US dollars, no more than Stripe can charge. */
export const depositAmountSchema = z
  .number()
  .positive("Deposit amount must be positive")
  .refine(isWholeCents, "Deposit amount must be in whole cents")
  .refine((amount) => !exceedsStripeMaximum(amount), DEPOSIT_TOO_LARGE_MESSAGE);

/**
 * `open`: the link can be paid. `processing`: the Client finished Checkout with
 * a delayed payment method and Stripe has not settled it yet. `failed`: that
 * delayed payment did not go through. `paid`: Stripe confirmed the payment.
 */
export const depositRequestStatusSchema = z.enum(["open", "processing", "failed", "paid"]);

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
  /** When Stripe said the link stops working. Requests stored before AgencyOS kept it have none. */
  expiresAt: z.iso.datetime().optional(),
});

export const depositRequestCreateRecordSchema = depositRequestSchema.omit({
  id: true,
  status: true,
  createdAt: true,
});

export type DepositRequestStatus = z.infer<typeof depositRequestStatusSchema>;
export type DepositRequest = z.infer<typeof depositRequestSchema>;
