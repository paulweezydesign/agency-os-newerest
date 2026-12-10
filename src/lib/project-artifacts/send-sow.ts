import type { PolicyGateService } from "@/lib/policy-gates/policy-gate-service";
import type { PolicyGate } from "@/lib/policy-gates/schemas";

/**
 * Queues a SOW send behind the policy gate. The gate stores the Client's
 * contact email, the subject and the body as they are now, and refuses the
 * request when the Client has no usable contact email. Nothing reaches the
 * Client until an Agent operator approves; approving emails exactly those
 * stored values through Resend.
 */
export const requestSowSendGate = (input: {
  policyGates: Pick<PolicyGateService, "request">;
  tenantId: string;
  projectId: string;
  artifactId: string;
  title: string;
  requestedBy: string;
  correlationId: string;
}): Promise<PolicyGate> =>
  input.policyGates.request({
    tenantId: input.tenantId,
    actionType: "sow_send",
    payload: {
      artifactId: input.artifactId,
      projectId: input.projectId,
      title: input.title,
    },
    projectId: input.projectId,
    requestedBy: input.requestedBy,
    correlationId: input.correlationId,
  });
