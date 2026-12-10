import { checkResendSettings } from "@/lib/email/resend-http-client";
import { IntegrationError } from "@/lib/integrations/errors";
import {
  describeIntegration,
  requireIntegration,
  type EnvSource,
  type IntegrationId,
} from "@/lib/integrations/registry";
import { PolicyGateExecutionError } from "@/lib/policy-gates/policy-gate-service";
import type { ApiResult } from "@/lib/policy-gates/policy-gates-api";
import {
  historicalGateBlockReason,
  type PolicyGate,
  type PolicyGateActionType,
  type PolicyGateEffectReference,
} from "@/lib/policy-gates/schemas";
import { checkStripeSettings } from "@/lib/stripe/stripe-http-client";

export type PolicyGateActionState = {
  error?: string;
  success?: string;
};

/** The service each live action goes through, as in src/lib/policy-gates/effects.ts. */
const GATE_PROVIDER = {
  client_email: "resend",
  sow_send: "resend",
  invoice_or_deposit: "stripe",
} as const satisfies Record<PolicyGateActionType, IntegrationId>;

type Provider = (typeof GATE_PROVIDER)[PolicyGateActionType];

const PROVIDER_NAME: Record<Provider, string> = {
  resend: "Resend",
  stripe: "Stripe",
};

const APPROVAL_EFFECT: Record<PolicyGateActionType, string> = {
  client_email: "Approving sends this email through Resend.",
  sow_send: "Approving emails the SOW to the Client's contact email through Resend.",
  invoice_or_deposit: "Approving creates a Stripe Checkout link for this Deposit.",
};

// The checks approval makes before the claim, as in src/lib/policy-gates/effects.ts.
const CHECK_SETTINGS: Record<Provider, (env?: EnvSource) => void> = {
  resend: (env) => checkResendSettings(requireIntegration("resend", env)),
  stripe: (env) => checkStripeSettings(requireIntegration("stripe", env)),
};

// The code the service records when it cannot confirm its own completion write.
const UNCONFIRMED = "effect_completion_unconfirmed";

// What handleDecidePolicyGate answers with 503 when a dry run's receipt was not recorded.
const DRY_RUN_RECOVERABLE = new PolicyGateExecutionError(true, undefined).message;

export const httpsUrl = (value: string | undefined): string | undefined => {
  if (value === undefined) return undefined;
  try {
    return new URL(value).protocol === "https:" ? value : undefined;
  } catch {
    return undefined;
  }
};

export type GateConnection =
  | { kind: "dry-run"; text: string }
  | { kind: "connected"; text: string }
  | { kind: "not-connected"; text: string; missing: string[] }
  | { kind: "unusable"; text: string };

// The adapters' messages name the variable and what it should hold, never its value.
const unusableSettings = (provider: Provider, env?: EnvSource): string | undefined => {
  try {
    CHECK_SETTINGS[provider](env);
    return undefined;
  } catch (error) {
    if (error instanceof IntegrationError) return error.message;
    throw error;
  }
};

/** Whether approving a pending gate can reach its service. Variable names only, never values. */
export const describeGateConnection = (
  gate: Pick<PolicyGate, "actionType" | "dryRun">,
  env?: EnvSource,
): GateConnection => {
  if (gate.dryRun) {
    return {
      kind: "dry-run",
      text: "Dry run: approving records a receipt and contacts no outside service.",
    };
  }
  const provider = GATE_PROVIDER[gate.actionType];
  const service = describeIntegration(provider, env);
  if (service.configured) {
    const unusable = unusableSettings(provider, env);
    if (unusable) {
      return {
        kind: "unusable",
        text: `${service.label} is set up, but approving is refused and the gate stays pending: ${unusable}`,
      };
    }
    return {
      kind: "connected",
      text: `${service.label} is connected. ${APPROVAL_EFFECT[gate.actionType]}`,
    };
  }
  return {
    kind: "not-connected",
    text: `${service.label} is not connected, so approving is refused and the gate stays pending.`,
    missing: service.missing,
  };
};

export type GateOutcome = {
  tone: "success" | "failure" | "attention" | "neutral";
  title: string;
  /** The recorded reason, shown as text. */
  reason?: string;
  /** What the Agent operator should do or look at next. */
  next?: string;
  reference?: { label: string; id: string; href?: string };
  /** An approved dry run whose receipt was not recorded can be recovered. */
  recoverable?: boolean;
};

const referenceOf = (
  reference: PolicyGateEffectReference | undefined,
): GateOutcome["reference"] => {
  if (!reference) return undefined;
  return reference.provider === "resend"
    ? { label: "Resend message id", id: reference.id }
    : { label: "Checkout Session id", id: reference.id, href: httpsUrl(reference.url) };
};

const whatToCheck = (gate: PolicyGate): string => {
  if (GATE_PROVIDER[gate.actionType] === "stripe") {
    return `Look in the Stripe Dashboard for a Checkout Session whose metadata has gateId ${gate.id}, and at the Project's Deposits, before requesting this Deposit again.`;
  }
  const to = typeof gate.payload.to === "string" ? ` to ${gate.payload.to}` : "";
  return `Look in Resend's sent emails for this email${to} before requesting it again.`;
};

const readableReason = (error: string | undefined): string | undefined =>
  error === UNCONFIRMED ? "AgencyOS could not record the result." : error;

/** What happened to a decided gate. Never reports an action that was not performed. */
export const describeGateOutcome = (gate: PolicyGate): GateOutcome => {
  const historical = historicalGateBlockReason(gate);
  if (historical) return { tone: "attention", title: historical };

  if (gate.status === "pending") {
    return { tone: "neutral", title: "Waiting for a decision. Nothing has been sent or charged." };
  }
  if (gate.status === "denied") {
    return { tone: "neutral", title: "Denied. Nothing was sent or charged." };
  }

  if (gate.dryRun) {
    return gate.effectStatus === "succeeded"
      ? { tone: "success", title: "Dry run recorded. Nothing was sent." }
      : {
          tone: "attention",
          title: "Dry run receipt not recorded. Nothing was sent.",
          next: "Recover the dry run to record its receipt.",
          recoverable: true,
        };
  }

  const provider = PROVIDER_NAME[GATE_PROVIDER[gate.actionType]];
  const reference = referenceOf(gate.effectReference);

  switch (gate.effectStatus) {
    case "succeeded":
      if (!reference) {
        return {
          tone: "attention",
          title: `Recorded as done, but no ${provider} reference was saved.`,
          next: `Approvals made before AgencyOS was connected to ${provider} sent nothing. ${whatToCheck(gate)}`,
        };
      }
      return gate.effectReference?.provider === "stripe"
        ? {
            tone: "success",
            title: "Stripe Checkout Session created.",
            next: "The Deposit is credited to the Project once Stripe confirms the payment.",
            reference,
          }
        : { tone: "success", title: "Sent through Resend.", reference };
    case "failed":
      return {
        tone: "failure",
        title: "Failed. Nothing left AgencyOS.",
        reason: readableReason(gate.effectError),
        next: "The action can be requested again.",
        reference,
      };
    case "running":
      return {
        tone: "attention",
        title: "Possibly interrupted.",
        next: `Approved, but the result was never recorded. If this does not change within a minute, AgencyOS stopped between calling ${provider} and recording what happened. ${whatToCheck(gate)}`,
        reference,
      };
    case "unknown":
    default:
      return {
        tone: "attention",
        title: `Outcome unknown. ${provider} may have acted.`,
        reason: readableReason(gate.effectError),
        next: whatToCheck(gate),
        reference,
      };
  }
};

const successMessage = (
  decision: "approve" | "deny" | "recover",
  gate: PolicyGate,
): string => {
  if (gate.status === "denied") return "Denied. Nothing was sent or charged.";
  if (gate.dryRun) {
    return decision === "recover"
      ? "Dry run receipt recorded. Nothing was sent."
      : "Dry run recorded. Nothing was sent.";
  }
  const outcome = describeGateOutcome(gate);
  return outcome.reference
    ? `${outcome.title} ${outcome.reference.label}: ${outcome.reference.id}.`
    : outcome.title;
};

/** The message for each outcome of handleDecidePolicyGate. */
export const describeDecisionResult = (
  decision: "approve" | "deny" | "recover",
  result: ApiResult<PolicyGate>,
): PolicyGateActionState => {
  switch (result.status) {
    case 200:
    case 201:
      return { success: successMessage(decision, result.body) };
    case 502:
      return { error: `Approved, but the action failed. ${result.body.error}` };
    case 503:
      if (decision === "recover") {
        return { error: "Dry run receipt still not recorded. Nothing was sent; try again." };
      }
      if (result.body.error === DRY_RUN_RECOVERABLE) {
        return {
          error: "Dry run approved, but its receipt was not recorded. Nothing was sent. Recover the dry run under Recent decisions.",
        };
      }
      return {
        error: "Outcome unknown: AgencyOS could not confirm what happened, and nothing will be retried. See Recent decisions for what to check.",
      };
    default:
      return { error: result.body.error };
  }
};

/** Whether the queue may have changed: the gate was decided now, or already by someone else (409). */
export const decisionChangesQueue = (status: ApiResult<PolicyGate>["status"]): boolean =>
  status === 200 || status === 409 || status === 502 || status === 503;
