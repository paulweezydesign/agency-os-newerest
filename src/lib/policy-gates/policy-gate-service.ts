import type { AgentActionLogRepository } from "@/lib/agent-action-logs/agent-action-log-repository";
import { z } from "zod";
import { isDeepStrictEqual } from "node:util";
import {
  findIntegrationError,
  IntegrationNotConfiguredError,
  type IntegrationError,
} from "@/lib/integrations/errors";
import { sanitizeProviderText } from "@/lib/integrations/http";
import type { IntegrationId } from "@/lib/integrations/registry";
import type { SlackNotifier } from "@/lib/slack/notify";
import type { PolicyGateRepository } from "./policy-gate-repository";
import {
  historicalGateBlockReason,
  decidePolicyGateInputSchema,
  policyGateEffectReferenceSchema,
  requestPolicyGateInputSchema,
  SOW_SNAPSHOT_KEY,
  type PolicyGate,
  type PolicyGateActionType,
  type PolicyGateEffectReference,
} from "./schemas";

export class PolicyGateNotFoundError extends Error {
  constructor(message = "Policy gate not found for tenant") {
    super(message);
    this.name = "PolicyGateNotFoundError";
  }
}

export class PolicyGateNotPendingError extends Error {
  constructor(message = "Policy gate is not pending") {
    super(message);
    this.name = "PolicyGateNotPendingError";
  }
}

export class HistoricalPolicyGateError extends Error {
  constructor(message: string) { super(message); this.name = "HistoricalPolicyGateError"; }
}
const assertSupportedGate = (gate: PolicyGate) => {
  const reason = historicalGateBlockReason(gate);
  if (reason) throw new HistoricalPolicyGateError(reason);
};

export class PolicyGateExecutionError extends Error {
  constructor(readonly recoverable: boolean, cause: unknown) {
    super(recoverable ? "Dry-run effect requires explicit recovery" : "Effect outcome requires manual reconciliation", { cause });
    this.name = "PolicyGateExecutionError";
  }
}

const sentence = (text: string): string =>
  /[.!?…]$/.test(text) ? text : `${text}.`;

/** The saved action cannot be performed. Found before the claim, it leaves the gate pending. */
export class InvalidPolicyGateEffectError extends Error {
  constructor(readonly reason: string) {
    super(`Approval not recorded. The saved action is invalid: ${sentence(reason)} Deny it and request a corrected action.`);
    this.name = "InvalidPolicyGateEffectError";
  }
}

/** The requested action cannot be performed as asked, so nothing is queued. */
export class InvalidPolicyGateRequestError extends Error {
  constructor(readonly reason: string) {
    super(sentence(reason));
    this.name = "InvalidPolicyGateRequestError";
  }
}

/**
 * The provider is not connected, or its settings are set but unusable. Found
 * before the claim, it leaves the gate pending.
 */
export class PolicyGateNotConnectedError extends Error {
  readonly service: IntegrationId;
  readonly missing: readonly string[];

  constructor(cause: IntegrationError) {
    super(`Approval not recorded. ${cause.message}`, { cause });
    this.name = "PolicyGateNotConnectedError";
    this.service = cause.service;
    this.missing = cause instanceof IntegrationNotConfiguredError ? cause.missing : [];
  }
}

/**
 * A store the effect must write to after the provider acts cannot be written
 * to now. Found before the claim, it leaves the gate pending and nothing is sent.
 */
export class PolicyGateStoreUnavailableError extends Error {
  constructor(what: string, cause: unknown) {
    super(
      `Approval not recorded. AgencyOS cannot store ${what} right now, so nothing was sent and the gate stays pending. Try again in a minute.`,
      { cause },
    );
    this.name = "PolicyGateStoreUnavailableError";
  }
}

/** The provider refused the approved action, so nothing left AgencyOS. */
export class PolicyGateEffectFailedError extends Error {
  constructor(readonly reason: string, cause: unknown) {
    super(`Nothing left AgencyOS. ${sentence(reason)} The action can be requested again.`, { cause });
    this.name = "PolicyGateEffectFailedError";
  }
}

/**
 * A runner throws this when it stopped before contacting the provider, such
 * as when a read after the claim failed. The gate is recorded failed.
 */
export class PolicyGateEffectNotStartedError extends Error {
  constructor(readonly reason: string, cause: unknown) {
    super(sentence(reason), { cause });
    this.name = "PolicyGateEffectNotStartedError";
  }
}

/**
 * A runner throws this when the provider acted but AgencyOS could not record
 * the result. The gate is left unknown and keeps the reference for
 * reconciliation; for a Checkout Session the reference says, when Stripe
 * told AgencyOS, whether the session was then expired or had been completed.
 */
export class PolicyGateEffectUnrecordedError extends Error {
  constructor(readonly effectReference: PolicyGateEffectReference, cause: unknown) {
    super("The provider acted but AgencyOS could not record the result", { cause });
    this.name = "PolicyGateEffectUnrecordedError";
  }
}

export class PolicyGateRequestConflictError extends Error {
  constructor() {
    super("Policy gate request key was already used for different input");
    this.name = "PolicyGateRequestConflictError";
  }
}

export type PolicyGateEffectInput = {
  gateId: string;
  /** The gate's own correlation id, not the decision's. */
  correlationId: string;
  actionType: PolicyGateActionType;
  payload: Record<string, unknown>;
  projectId?: string;
  tenantId: string;
};

/**
 * Performs an approved effect. It may resolve to the provider's reference
 * (`{ provider, id, url? }`), which the gate stores as `effectReference`.
 * A failure whose integration outcome is `not_performed`, an
 * InvalidPolicyGateEffectError or a PolicyGateEffectNotStartedError is
 * recorded as `failed`; anything else as `unknown`.
 */
export type PolicyGateEffectRunner = (input: PolicyGateEffectInput) => Promise<unknown>;

/**
 * Runs before a live gate is claimed and never contacts a provider. Throws
 * InvalidPolicyGateEffectError, PolicyGateNotConnectedError or
 * PolicyGateStoreUnavailableError to refuse the approval.
 */
export type PolicyGateEffectPreparer = (input: PolicyGateEffectInput) => Promise<void>;

/**
 * Runs when a live gate is requested and returns the payload to store, so
 * the approver sees what approving will do. Throws
 * InvalidPolicyGateRequestError to refuse the request.
 */
export type PolicyGateRequestResolver = (input: {
  tenantId: string;
  actionType: PolicyGateActionType;
  payload: Record<string, unknown>;
  projectId?: string;
}) => Promise<Record<string, unknown>>;

// Once a gate or its outcome is recorded, a lost log entry or notice must not
// turn it into an error. Only the error's class is logged: a database error
// message can carry a host or connection string.
const afterRecorded = async (gateId: string, what: string, write: () => Promise<unknown>) => {
  try {
    await write();
  } catch (error) {
    console.error(
      `[policy-gates] gate ${gateId} is recorded, but ${what} failed: ${
        error instanceof Error ? error.name : "unknown error"
      }`,
    );
  }
};

const UNCONFIRMED = "effect_completion_unconfirmed";

const notPerformedReason = (error: unknown): string | null => {
  if (error instanceof PolicyGateEffectUnrecordedError) return null;
  if (error instanceof InvalidPolicyGateEffectError || error instanceof PolicyGateEffectNotStartedError) {
    return error.reason;
  }
  const integration = findIntegrationError(error);
  return integration?.outcome === "not_performed"
    ? sanitizeProviderText(integration.message)
    : null;
};

export type PolicyGateService = {
  request: (input: {
    tenantId: string;
    actionType: PolicyGateActionType;
    payload?: Record<string, unknown>;
    projectId?: string;
    requestedBy: string;
    correlationId: string;
    dryRun?: boolean;
    requestKey?: string;
  }) => Promise<PolicyGate>;
  listPending: (tenantId: string) => Promise<PolicyGate[]>;
  list: (tenantId: string, limit?: number) => Promise<PolicyGate[]>;
  approve: (input: {
    tenantId: string;
    gateId: string;
    decidedBy: string;
    correlationId: string;
  }) => Promise<PolicyGate>;
  deny: (input: {
    tenantId: string;
    gateId: string;
    decidedBy: string;
    correlationId: string;
  }) => Promise<PolicyGate>;
  recover: (input: {
    tenantId: string;
    gateId: string;
    decidedBy: string;
    correlationId: string;
  }) => Promise<PolicyGate>;
};

// The SOW snapshot marker is AgencyOS's to write: whatever a request carried
// under that key is dropped, so no stored payload has one a caller chose.
const withoutSowSnapshot = (payload: Record<string, unknown>): Record<string, unknown> =>
  Object.fromEntries(Object.entries(payload).filter(([key]) => key !== SOW_SNAPSHOT_KEY));

const validateDryRun = (gate: { actionType: PolicyGateActionType; payload: Record<string, unknown> }) => {
  z.literal("client_email").parse(gate.actionType);
  z.email().refine((address) => address.toLowerCase().endsWith(".test"),
    "Dry-run effects require a synthetic .test address").parse(gate.payload.to);
};

type Approval = {
  repository: PolicyGateRepository;
  actionLogs: AgentActionLogRepository;
  claimed: PolicyGate;
  decidedBy: string;
  decisionCorrelationId: string;
};

// Every caller has recorded the failure first, so a lost entry must not
// replace the error the approval answers with.
const logApprovalFailure = (
  { actionLogs, claimed, decidedBy, decisionCorrelationId }: Approval,
  output: Record<string, unknown>,
) =>
  afterRecorded(claimed.id, "the policyGates.approve error entry", () => actionLogs.append({
    tenantId: claimed.tenantId, agentName: decidedBy,
    toolName: "policyGates.approve", input: { gateId: claimed.id, decisionCorrelationId },
    output, status: "error", correlationId: claimed.correlationId, projectId: claimed.projectId }));

// Dry runs have a single atomic, recoverable DB effect.
const completeDryRun = async (approval: Approval): Promise<PolicyGate> => {
  const { repository, claimed } = approval;
  try {
    // Another explicit dry-run recovery may already have committed the receipt.
    const gate = await repository.completeDryRun(claimed.tenantId, claimed.id)
      ?? await repository.getByTenantAndId(claimed.tenantId, claimed.id);
    if (!gate?.effectRan) throw new Error("Effect completion was not recorded");
    return gate;
  } catch (error) {
    await repository.failEffect(claimed.tenantId, claimed.id, "failed", UNCONFIRMED);
    await logApprovalFailure(approval, { completionUnconfirmed: true, recoverable: true });
    throw new PolicyGateExecutionError(true, error);
  }
};

// The effect may have happened. Never retry it automatically.
const recordUnknown = async (
  approval: Approval,
  error: unknown,
  effectReference?: PolicyGateEffectReference,
): Promise<never> => {
  const { repository, claimed } = approval;
  const integration = findIntegrationError(error);
  await repository.failEffect(claimed.tenantId, claimed.id, "unknown",
    integration ? sanitizeProviderText(integration.message) : UNCONFIRMED, effectReference);
  await logApprovalFailure(approval,
    { completionUnconfirmed: true, recoverable: false, ...(effectReference ? { effectReference } : {}) });
  throw new PolicyGateExecutionError(false, error);
};

const performEffect = async (approval: Approval, runEffect: PolicyGateEffectRunner): Promise<PolicyGate> => {
  const { repository, claimed } = approval;
  let outcome: unknown;
  try {
    outcome = await runEffect({ gateId: claimed.id, correlationId: claimed.correlationId,
      actionType: claimed.actionType, payload: claimed.payload,
      projectId: claimed.projectId, tenantId: claimed.tenantId });
  } catch (error) {
    const reason = notPerformedReason(error);
    if (reason === null) {
      return recordUnknown(approval, error,
        error instanceof PolicyGateEffectUnrecordedError ? error.effectReference : undefined);
    }
    await repository.failEffect(claimed.tenantId, claimed.id, "failed", reason);
    await logApprovalFailure(approval, { effectStatus: "failed", error: reason });
    throw new PolicyGateEffectFailedError(reason, error);
  }

  const effectReference = policyGateEffectReferenceSchema.safeParse(outcome).data;
  try {
    const gate = await repository.completeEffect(claimed.tenantId, claimed.id, effectReference)
      ?? await repository.getByTenantAndId(claimed.tenantId, claimed.id);
    if (!gate?.effectRan) throw new Error("Effect completion was not recorded");
    return gate;
  } catch (error) {
    return recordUnknown(approval, error, effectReference);
  }
};

export const createPolicyGateService = (
  repository: PolicyGateRepository,
  actionLogs: AgentActionLogRepository,
  runEffect: PolicyGateEffectRunner,
  notifier?: Pick<SlackNotifier, "notifyPolicyGate">,
  prepareEffect?: PolicyGateEffectPreparer,
  resolveRequest?: PolicyGateRequestResolver,
): PolicyGateService => ({
  request: async ({
    tenantId,
    actionType,
    payload = {},
    projectId,
    requestedBy,
    correlationId,
    dryRun,
    requestKey,
  }) => {
    const requested = requestPolicyGateInputSchema.parse({
      actionType,
      payload,
      projectId,
      dryRun,
      requestKey,
    });
    const parsed = { ...requested, payload: withoutSowSnapshot(requested.payload) };
    if (!parsed.dryRun && parsed.payload.executionMode === "dry-run") {
      throw new HistoricalPolicyGateError("Synthetic requests must use the explicit dryRun receipt protocol.");
    }
    if (parsed.dryRun) validateDryRun(parsed);
    const stored = parsed.dryRun || !resolveRequest
      ? parsed.payload
      : await resolveRequest({ tenantId, actionType: parsed.actionType,
        payload: parsed.payload, projectId: parsed.projectId });

    const { gate, created } = await repository.createOnce({
      tenantId,
      actionType: parsed.actionType,
      payload: stored,
      projectId: parsed.projectId,
      requestedBy,
      correlationId,
      dryRun: parsed.dryRun,
      requestKey: parsed.requestKey,
    });
    if (!created && (gate.actionType !== parsed.actionType ||
      Boolean(gate.dryRun) !== Boolean(parsed.dryRun) ||
      gate.projectId !== parsed.projectId || !isDeepStrictEqual(gate.payload, stored))) {
      throw new PolicyGateRequestConflictError();
    }

    assertSupportedGate(gate);
    // Only the request that stored the gate writes its entry and sends its notice.
    if (!created) return gate;
    await afterRecorded(gate.id, "the policyGates.request entry", () => actionLogs.append({
      tenantId,
      agentName: requestedBy,
      toolName: "policyGates.request",
      input: {
        actionType: parsed.actionType,
        payload: stored,
        projectId: parsed.projectId,
      },
      output: { gate },
      status: "success",
      correlationId,
      projectId: parsed.projectId,
    }));

    if (!gate.dryRun) await notifier?.notifyPolicyGate({
      tenantId,
      event: "requested",
      gate,
      correlationId,
    });

    return gate;
  },
  listPending: (tenantId) => repository.listPendingByTenant(tenantId),
  list: (tenantId, limit) => repository.listByTenant(tenantId, limit),
  approve: async ({ tenantId, gateId, decidedBy, correlationId: decisionCorrelationId }) => {
    decidePolicyGateInputSchema.parse({ decision: "approve" });
    const existing = await repository.getByTenantAndId(tenantId, gateId);

    if (!existing) {
      throw new PolicyGateNotFoundError();
    }
    assertSupportedGate(existing);
    const correlationId = existing.correlationId;

    if (existing.status !== "pending" || existing.executionState !== undefined) {
      throw new PolicyGateNotPendingError(
        `Policy gate is already ${existing.status}`,
      );
    }

    if (existing.dryRun) {
      validateDryRun(existing);
    } else {
      // Refuses an invalid action or a provider that is not connected before
      // the claim, so the gate stays pending and nothing is recorded.
      await prepareEffect?.({ gateId, correlationId, actionType: existing.actionType,
        payload: existing.payload, projectId: existing.projectId, tenantId });
    }
    const claimed = await repository.applyDecision(tenantId, gateId, {
      status: "approved",
      decidedBy,
      effectRan: false,
    });
    if (!claimed) throw new PolicyGateNotPendingError();

    const approval = { repository, actionLogs, claimed, decidedBy, decisionCorrelationId };
    const gate = claimed.dryRun
      ? await completeDryRun(approval)
      : await performEffect(approval, runEffect);

    await afterRecorded(gateId, "the policyGates.approve log entry", () => actionLogs.append({
      tenantId,
      agentName: decidedBy,
      toolName: "policyGates.approve",
      input: { gateId, decisionCorrelationId },
      output: { gate },
      status: "success",
      correlationId,
      projectId: gate.projectId,
    }));

    if (!gate.dryRun) await afterRecorded(gateId, "the approval notice", async () =>
      notifier?.notifyPolicyGate({
        tenantId,
        event: "approved",
        gate,
        correlationId,
      }));

    return gate;
  },
  deny: async ({ tenantId, gateId, decidedBy, correlationId: decisionCorrelationId }) => {
    decidePolicyGateInputSchema.parse({ decision: "deny" });
    const existing = await repository.getByTenantAndId(tenantId, gateId);

    if (!existing) {
      throw new PolicyGateNotFoundError();
    }
    assertSupportedGate(existing);
    const correlationId = existing.correlationId;

    if (existing.status !== "pending" || existing.executionState !== undefined) {
      throw new PolicyGateNotPendingError(
        `Policy gate is already ${existing.status}`,
      );
    }

    const gate = await repository.applyDecision(tenantId, gateId, {
      status: "denied",
      decidedBy,
      effectRan: false,
    });

    if (!gate) {
      throw new PolicyGateNotPendingError();
    }

    await afterRecorded(gateId, "the policyGates.deny entry", () => actionLogs.append({
      tenantId,
      agentName: decidedBy,
      toolName: "policyGates.deny",
      input: { gateId, decisionCorrelationId },
      output: { gate },
      status: "success",
      correlationId,
      projectId: gate.projectId,
    }));

    if (!gate.dryRun) await notifier?.notifyPolicyGate({
      tenantId,
      event: "denied",
      gate,
      correlationId,
    });

    return gate;
  },
  recover: async ({ tenantId, gateId, decidedBy, correlationId: decisionCorrelationId }) => {
    const existing = await repository.getByTenantAndId(tenantId, gateId);
    if (!existing) throw new PolicyGateNotFoundError();
    assertSupportedGate(existing);
    const correlationId = existing.correlationId;
    if (!existing.dryRun || existing.status !== "approved" || existing.executionState !== undefined) {
      throw new PolicyGateNotPendingError("Only an approved dry-run effect can be recovered");
    }
    validateDryRun(existing);
    try {
      const gate = existing.effectRan ? existing :
        await repository.completeDryRun(tenantId, gateId)
          ?? await repository.getByTenantAndId(tenantId, gateId);
      if (!gate?.effectRan) throw new Error("Dry-run completion was not recorded");
      await actionLogs.append({ tenantId, agentName: decidedBy,
        toolName: "policyGates.recover", input: { gateId, decisionCorrelationId }, output: { gate },
        status: "success", correlationId, projectId: gate.projectId });
      return gate;
    } catch (error) {
      await repository.failEffect(tenantId, gateId, "failed", UNCONFIRMED);
      throw new PolicyGateExecutionError(true, error);
    }
  },
});
