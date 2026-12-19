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
    /** The caller's key for this request: a repeat with it answers the gate the first stored. */
    requestKey?: string;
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
    requestKey,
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
      requestKey,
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
  /**
   * The session does not carry what AgencyOS stored for it; nothing is
   * credited. Tenant, Project and gate are the stored request's, not the session's.
   */
  | { outcome: "mismatch"; tenantId: string; projectId: string; gateId: string }
  | {
      /**
       * `payment_processing`: the Client finished Checkout with a delayed
       * payment method. `payment_failed`: that payment did not go through.
       * `already_settled`: the request was already paid or failed, so this
       * event changed nothing.
       */
      outcome: "payment_processing" | "payment_failed" | "already_settled";
      tenantId: string;
      projectId: string;
      gateId: string;
    }
  | {
      outcome: "credited" | "already_credited";
      tenantId: string;
      projectId: string;
      gateId: string;
      /** The stored request's amount, which is what the Project was credited. */
      amount: number;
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

type DepositRequestLookup = Pick<DepositRequestRepository, "getBySessionId">;

const findMatchingRequest = async (
  depositRequests: DepositRequestLookup,
  session: CheckoutSessionPayment,
): Promise<
  { request: DepositRequest } | Extract<ApplyCheckoutResult, { outcome: "unknown_session" | "mismatch" }>
> => {
  const request = await depositRequests.getBySessionId(session.id);
  if (!request) return { outcome: "unknown_session" };
  if (!matchesDepositRequest(session, request)) {
    return {
      outcome: "mismatch",
      tenantId: request.tenantId,
      projectId: request.projectId,
      gateId: request.gateId,
    };
  }
  return { request };
};

/**
 * A completed Checkout Session that is not paid yet: the Client chose a
 * delayed payment method, so the Deposit request is marked processing and
 * no longer shown as an open link. https://docs.stripe.com/checkout/fulfillment
 */
export const applyCheckoutPending = async (
  deps: {
    depositRequests: Pick<DepositRequestRepository, "getBySessionId" | "markProcessing">;
  },
  session: CheckoutSessionPayment,
): Promise<ApplyCheckoutResult> => {
  const found = await findMatchingRequest(deps.depositRequests, session);
  if (!("request" in found)) return found;
  const { request } = found;

  const moved = await deps.depositRequests.markProcessing(session.id);
  return {
    // A request read as open that did not move was paid or failed meanwhile.
    outcome: moved || request.status === "processing" ? "payment_processing" : "already_settled",
    tenantId: request.tenantId,
    projectId: request.projectId,
    gateId: request.gateId,
  };
};

/**
 * A delayed payment that did not go through. Nothing is credited, and the
 * Deposit request is marked failed unless it was already paid.
 * https://docs.stripe.com/api/events/types
 */
export const applyCheckoutFailed = async (
  deps: {
    depositRequests: Pick<DepositRequestRepository, "getBySessionId" | "markFailed">;
  },
  session: CheckoutSessionPayment,
): Promise<ApplyCheckoutResult> => {
  const found = await findMatchingRequest(deps.depositRequests, session);
  if (!("request" in found)) return found;
  const { request } = found;

  const moved = await deps.depositRequests.markFailed(session.id);
  return {
    outcome: moved || request.status === "failed" ? "payment_failed" : "already_settled",
    tenantId: request.tenantId,
    projectId: request.projectId,
    gateId: request.gateId,
  };
};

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

  const found = await findMatchingRequest(deps.depositRequests, session);
  if (!("request" in found)) return found;
  const { request } = found;

  // Also moves a failed request: Stripe confirming the payment outranks an
  // earlier failure, so the request ends paid like the credit below.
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
    gateId: request.gateId,
    amount: request.amount,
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
