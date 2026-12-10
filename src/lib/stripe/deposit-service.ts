import type { PolicyGateService } from "@/lib/policy-gates/policy-gate-service";
import type { PolicyGate } from "@/lib/policy-gates/schemas";
import type { ProjectRepository } from "@/lib/projects/project-repository";
import {
  ProjectNotFoundError,
  type ProjectService,
} from "@/lib/projects/project-service";
import type { DepositRequestRepository } from "./deposit-request-repository";
import {
  DEPOSIT_TOO_LARGE_MESSAGE,
  depositAmountSchema,
  exceedsStripeMaximum,
  type DepositRequest,
} from "./deposit-request-schemas";
import type { StripeWebhookEvent } from "./stripe-client";

export type DepositService = {
  requestDeposit: (input: {
    tenantId: string;
    projectId: string;
    amount: number;
    requestedBy: string;
    correlationId: string;
  }) => Promise<PolicyGate>;
};

export const createDepositService = (deps: {
  projects: Pick<ProjectService, "get">;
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
});

export type CheckoutSessionPayment = StripeWebhookEvent["data"]["object"];

export type ApplyCheckoutResult =
  /** Not paid yet; a delayed payment method credits on its async_payment_succeeded event. */
  | { outcome: "awaiting_payment" }
  /** No Deposit request holds this Checkout Session: AgencyOS did not create it, or could not record it. */
  | { outcome: "unknown_session" }
  /** The session does not carry what AgencyOS stored for it; nothing is credited. */
  | { outcome: "mismatch" }
  | {
      outcome: "credited" | "already_credited";
      tenantId: string;
      projectId: string;
      depositTotal: number;
    };

/**
 * Stripe's fulfillment rule: fulfil unless payment_status is `unpaid`.
 * https://docs.stripe.com/checkout/fulfillment
 */
export const isCheckoutPaid = (session: CheckoutSessionPayment): boolean =>
  session.payment_status === "paid" ||
  session.payment_status === "no_payment_required";

const matchesDepositRequest = (
  session: CheckoutSessionPayment,
  request: DepositRequest,
): boolean =>
  session.metadata.tenantId === request.tenantId &&
  session.metadata.projectId === request.projectId &&
  (session.metadata.gateId === undefined || session.metadata.gateId === request.gateId) &&
  session.currency.toLowerCase() === request.currency &&
  // Stripe sends cents; the request holds whole-cent dollars.
  session.amount_total === Math.round(request.amount * 100);

/**
 * Credits the Project of a paid Checkout Session once, whichever events carry
 * it, in any order, concurrently or more than once. Tenant, Project and amount
 * come from the Deposit request AgencyOS stored when it created the session.
 */
export const applyCheckoutCompleted = async (
  deps: {
    depositRequests: Pick<DepositRequestRepository, "getBySessionId" | "markPaid">;
    projects: Pick<ProjectRepository, "creditDepositByTenantAndId">;
  },
  session: CheckoutSessionPayment,
): Promise<ApplyCheckoutResult> => {
  if (!isCheckoutPaid(session)) {
    return { outcome: "awaiting_payment" };
  }

  const request = await deps.depositRequests.getBySessionId(session.id);
  if (!request) {
    return { outcome: "unknown_session" };
  }
  if (!matchesDepositRequest(session, request)) {
    return { outcome: "mismatch" };
  }

  await deps.depositRequests.markPaid(session.id);
  // A request already paid is credited too: crediting is idempotent on the
  // session, and a delivery that stopped between these two writes is applied
  // again by the next one.
  const credit = await deps.projects.creditDepositByTenantAndId(
    request.tenantId,
    request.projectId,
    { sessionId: request.sessionId, amount: request.amount },
  );
  if (!credit) {
    throw new ProjectNotFoundError();
  }

  return {
    outcome: credit.credited ? "credited" : "already_credited",
    tenantId: request.tenantId,
    projectId: request.projectId,
    depositTotal: credit.project.depositTotal,
  };
};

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
    throw new Error(
      typeof payload.amount === "number" && exceedsStripeMaximum(payload.amount)
        ? `${DEPOSIT_TOO_LARGE_MESSAGE}.`
        : "The Deposit amount must be a positive number of dollars in whole cents.",
    );
  }
  if (payload.currency !== undefined &&
    (typeof payload.currency !== "string" || payload.currency.toLowerCase() !== "usd")) {
    throw new Error("Deposits are collected in US dollars only.");
  }
  return { amount: amount.data, projectId, currency: "usd" as const };
};
