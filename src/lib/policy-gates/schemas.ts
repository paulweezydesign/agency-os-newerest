import { z } from "zod";

export const policyGateActionTypeSchema = z.enum([
  "client_email",
  "sow_send",
  "invoice_or_deposit",
]);

export const policyGateStatusSchema = z.enum([
  "pending",
  "approved",
  "denied",
]);

export const policyGatePayloadSchema = z.record(z.string(), z.unknown());

/**
 * Marks a `sow_send` payload whose recipient, subject and body AgencyOS read
 * from its own records when the send was requested. A request cannot carry
 * it: the service removes the key from every incoming payload and only the
 * request resolver writes it, so `to`, `subject` and `body` beside it are
 * never the caller's.
 */
export const SOW_SNAPSHOT_KEY = "sowSnapshot";
export const SOW_SNAPSHOT_VERSION = 1;

export const hasSowSnapshot = (payload: Record<string, unknown>): boolean =>
  payload[SOW_SNAPSHOT_KEY] === SOW_SNAPSHOT_VERSION;

/** What the provider returned for a performed effect: a Resend email id, or a Stripe Checkout Session id and link. */
export const policyGateEffectReferenceSchema = z.object({
  provider: z.enum(["resend", "stripe"]),
  id: z.string().min(1),
  url: z.string().min(1).optional(),
  /**
   * Set only on a Deposit gate left unknown because AgencyOS could not store
   * the Deposit request: how the Checkout Session ended when AgencyOS then
   * asked Stripe to expire it. `expired`: nothing can be paid through it.
   * `complete`: the Client had already finished Checkout. Absent when AgencyOS
   * did not ask (a read found the Deposit request stored after all, or could
   * not tell) or Stripe's answers did not say, so the session may still be open.
   */
  sessionStatus: z.enum(["expired", "complete"]).optional(),
});

export const policyGateSchema = z.object({
  id: z.string().min(1),
  tenantId: z.string().min(1),
  actionType: policyGateActionTypeSchema,
  status: policyGateStatusSchema,
  payload: policyGatePayloadSchema,
  projectId: z.string().optional(),
  requestedBy: z.string().min(1),
  decidedBy: z.string().optional(),
  correlationId: z.string().min(1),
  effectRan: z.boolean(),
  workflowRunId: z.string().optional(),
  executionState: z.enum(["claimed", "uncertain", "completed"]).optional(),
  dryRun: z.boolean().optional(),
  requestKey: z.string().min(1).optional(),
  effectStatus: z.enum(["idle", "running", "succeeded", "failed", "unknown"]).optional(),
  effectError: z.string().optional(),
  effectReference: policyGateEffectReferenceSchema.optional(),
  effectReceipt: z.object({
    key: z.string(),
    mode: z.literal("dry-run"),
    recordedAt: z.string(),
  }).optional(),
  createdAt: z.string().min(1),
  decidedAt: z.string().optional(),
});

export const requestPolicyGateInputSchema = z.object({
  actionType: policyGateActionTypeSchema,
  payload: policyGatePayloadSchema.default({}),
  projectId: z.string().min(1).optional(),
  dryRun: z.boolean().optional(),
  requestKey: z.string().min(1).optional(),
});

export const decidePolicyGateInputSchema = z.object({
  decision: z.enum(["approve", "deny", "recover"]),
});

export type PolicyGateActionType = z.infer<typeof policyGateActionTypeSchema>;
export type PolicyGateStatus = z.infer<typeof policyGateStatusSchema>;
export type PolicyGate = z.infer<typeof policyGateSchema>;
export type PolicyGateEffectReference = z.infer<
  typeof policyGateEffectReferenceSchema
>;
export type RequestPolicyGateInput = z.infer<
  typeof requestPolicyGateInputSchema
>;
export type DecidePolicyGateInput = z.infer<typeof decidePolicyGateInputSchema>;

/** Historical markers are evidence to block generic effects, not authority to
 * migrate an old gate into the foundation receipt protocol. */
export const historicalGateBlockReason = (gate: Pick<PolicyGate, "dryRun" | "workflowRunId" | "executionState" | "payload" | "status" | "effectRan" | "effectStatus">): string | null => {
  if (gate.executionState !== undefined) return "Historical execution requires reconciliation; no decision or effect was performed.";
  if (!gate.dryRun && (gate.workflowRunId !== undefined || gate.payload.executionMode === "dry-run")) {
    return gate.status === "pending" && !gate.effectRan && (!gate.effectStatus || gate.effectStatus === "idle")
      ? "Historical synthetic gate is undecided; format review is required before a decision. No effect was performed."
      : "Historical synthetic outcome requires reconciliation; no decision or effect was performed.";
  }
  return null;
};
