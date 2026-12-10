import type { PolicyGateService } from "@/lib/policy-gates/policy-gate-service";
import type { PolicyGate } from "@/lib/policy-gates/schemas";
import {
  ProjectNotFoundError,
  type ProjectService,
} from "@/lib/projects/project-service";
import { depositAmountSchema } from "./deposit-request-schemas";

export type DepositService = {
  requestDeposit: (input: {
    tenantId: string;
    projectId: string;
    amount: number;
    requestedBy: string;
    correlationId: string;
  }) => Promise<PolicyGate>;
  applyCheckoutCompleted: (input: {
    tenantId: string;
    projectId: string;
    amount: number;
    sessionId: string;
  }) => Promise<{ projectId: string; depositTotal: number }>;
};

export const createDepositService = (deps: {
  projects: Pick<ProjectService, "get" | "recordDeposit">;
  policyGates: Pick<PolicyGateService, "request">;
}): DepositService => ({
  requestDeposit: async ({
    tenantId,
    projectId,
    amount,
    requestedBy,
    correlationId,
  }) => {
    depositAmountSchema.parse(amount);

    const project = await deps.projects.get(tenantId, projectId);
    if (!project) {
      throw new ProjectNotFoundError();
    }

    return deps.policyGates.request({
      tenantId,
      actionType: "invoice_or_deposit",
      projectId,
      requestedBy,
      correlationId,
      payload: {
        kind: "deposit",
        amount,
        projectId,
        currency: "usd",
      },
    });
  },
  applyCheckoutCompleted: async ({
    tenantId,
    projectId,
    amount,
  }) => {
    const project = await deps.projects.recordDeposit({
      tenantId,
      projectId,
      amount,
    });
    return { projectId: project.id, depositTotal: project.depositTotal };
  },
});

/** The Deposit an approved `invoice_or_deposit` gate asks for. Throws with the reason it cannot be charged. */
export const readDepositEffectPayload = ({
  payload,
  projectId: gateProjectId,
}: { payload: Record<string, unknown>; projectId?: string }) => {
  const projectId = gateProjectId ?? (typeof payload.projectId === "string" ? payload.projectId : undefined);
  if (!projectId) {
    throw new Error("The Deposit names no Project.");
  }
  const amount = depositAmountSchema.safeParse(payload.amount);
  if (!amount.success) {
    throw new Error("The Deposit amount must be a positive number of dollars in whole cents.");
  }
  if (payload.currency !== undefined &&
    (typeof payload.currency !== "string" || payload.currency.toLowerCase() !== "usd")) {
    throw new Error("Deposits are collected in US dollars only.");
  }
  return { amount: amount.data, projectId, currency: "usd" as const };
};
