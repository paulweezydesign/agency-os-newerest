import type { ClientRepository } from "@/lib/clients/client-repository";
import type { ResendClient } from "@/lib/email/resend-client";
import { checkResendSettings, isResendRecipient } from "@/lib/email/resend-http-client";
import { IntegrationError } from "@/lib/integrations/errors";
import {
  notConfiguredError,
  readIntegration,
  requireIntegration,
  type EnvSource,
} from "@/lib/integrations/registry";
import type { ArtifactRepository } from "@/lib/project-artifacts/artifact-repository";
import type { ProjectRepository } from "@/lib/projects/project-repository";
import type { DepositRequestRepository } from "@/lib/stripe/deposit-request-repository";
import { readDepositEffectPayload } from "@/lib/stripe/deposit-service";
import type { StripeClient } from "@/lib/stripe/stripe-client";
import { checkStripeSettings } from "@/lib/stripe/stripe-http-client";
import {
  InvalidPolicyGateEffectError,
  InvalidPolicyGateRequestError,
  PolicyGateEffectUnrecordedError,
  PolicyGateNotConnectedError,
  PolicyGateStoreUnavailableError,
  type PolicyGateEffectInput,
  type PolicyGateEffectPreparer,
  type PolicyGateEffectRunner,
  type PolicyGateRequestResolver,
} from "./policy-gate-service";
import {
  hasSowSnapshot,
  SOW_SNAPSHOT_KEY,
  SOW_SNAPSHOT_VERSION,
  type PolicyGateActionType,
  type PolicyGateEffectReference,
} from "./schemas";

export type PolicyGateEffectDeps = {
  /** Called only after the gate is claimed. */
  resend: () => ResendClient;
  /** Called only after the gate is claimed. */
  stripe: () => Pick<StripeClient, "createCheckoutSession">;
  artifacts: Pick<ArtifactRepository, "getByTenantAndId">;
  projects: Pick<ProjectRepository, "getByTenantAndId">;
  clients: Pick<ClientRepository, "getByTenantAndId">;
  depositRequests: Pick<DepositRequestRepository, "ready" | "create">;
  env?: EnvSource;
};

export type PolicyGateEffects = {
  resolveRequest: PolicyGateRequestResolver;
  prepare: PolicyGateEffectPreparer;
  run: PolicyGateEffectRunner;
};

type Email = { to: string; subject: string; body: string; clientId?: string };

type Effect =
  | { provider: "resend"; email: Email }
  | { provider: "stripe"; deposit: { projectId: string; amount: number } };

const PROVIDER = {
  client_email: "resend",
  sow_send: "resend",
  invoice_or_deposit: "stripe",
} as const satisfies Record<PolicyGateActionType, Effect["provider"]>;

/** Resend and Stripe each perform at most one request per key, so a repeated approval cannot act twice. */
export const policyGateIdempotencyKey = (gateId: string): string =>
  `policy-gate/${gateId}`;

// The Resend adapter's own recipient rule, applied before the claim so the
// adapter never refuses a recipient after it.
const readRecipient = (value: unknown, label: string): string => {
  const to = typeof value === "string" ? value.trim() : "";
  if (!isResendRecipient(to)) {
    throw new InvalidPolicyGateEffectError(
      `${label} must be one email address such as name@example.com, without a display name.`,
    );
  }
  return to;
};

const readText = (value: unknown, reason: string): string => {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new InvalidPolicyGateEffectError(reason);
  }
  return value;
};

export const readEmailPayload = (payload: Record<string, unknown>): Email => ({
  to: readRecipient(payload.to, "The recipient"),
  subject: readText(payload.subject, "The email has no subject."),
  body: readText(payload.body, "The email has no body."),
  clientId: typeof payload.clientId === "string" ? payload.clientId : undefined,
});

// Settings that are set but unusable are refused here, before the claim,
// with the adapter's own explanation, so the gate stays pending.
const checkProviderSettings = (provider: Effect["provider"], env?: EnvSource): void => {
  if (!readIntegration(provider, env).configured) {
    throw new PolicyGateNotConnectedError(notConfiguredError(provider, env));
  }
  try {
    if (provider === "resend") {
      checkResendSettings(requireIntegration("resend", env));
    } else {
      checkStripeSettings(requireIntegration("stripe", env));
    }
  } catch (error) {
    if (error instanceof IntegrationError) throw new PolicyGateNotConnectedError(error);
    throw error;
  }
  // Without the webhook no payment through the link is ever credited.
  if (provider === "stripe" && !readIntegration("stripeWebhook", env).configured) {
    throw new PolicyGateNotConnectedError(notConfiguredError("stripeWebhook", env));
  }
};

// Gates requested before the recipient and content were stored with the request.
const UNRESOLVED_SOW =
  "It was requested before AgencyOS stored the recipient and content of a SOW send, so what it would send cannot be shown";

// Only the snapshot marker says the stored recipient and content are
// AgencyOS's: an older request could carry its own `to`, `subject` and `body`.
const readStoredSow = (payload: Record<string, unknown>): Email => {
  if (!hasSowSnapshot(payload)) throw new InvalidPolicyGateEffectError(UNRESOLVED_SOW);
  return readEmailPayload(payload);
};

export const createPolicyGateEffects = (
  deps: PolicyGateEffectDeps,
): PolicyGateEffects => {
  // Reads the SOW and its recipient from AgencyOS records when the send is requested.
  const readSow = async ({ tenantId, payload, projectId: gateProjectId }: Pick<PolicyGateEffectInput, "tenantId" | "payload" | "projectId">): Promise<Email> => {
    const artifactId = payload.artifactId;
    const projectId = gateProjectId ?? payload.projectId;
    if (typeof artifactId !== "string" || typeof projectId !== "string") {
      throw new InvalidPolicyGateEffectError("The SOW send names no artifact or Project.");
    }
    const artifact = await deps.artifacts.getByTenantAndId(tenantId, artifactId);
    if (!artifact || artifact.kind !== "sow" || artifact.projectId !== projectId) {
      throw new InvalidPolicyGateEffectError("The SOW artifact no longer exists on this Project.");
    }
    const project = await deps.projects.getByTenantAndId(tenantId, projectId);
    if (!project) {
      throw new InvalidPolicyGateEffectError("The Project no longer exists.");
    }
    const client = await deps.clients.getByTenantAndId(tenantId, project.clientId);
    if (!client?.contactEmail) {
      throw new InvalidPolicyGateEffectError("The Project's Client has no contact email.");
    }
    return {
      to: readRecipient(client.contactEmail, "The Client's contact email"),
      subject: `Statement of work: ${artifact.title}`,
      body: artifact.body,
      clientId: client.id,
    };
  };

  const readDeposit = async (input: PolicyGateEffectInput) => {
    let deposit: ReturnType<typeof readDepositEffectPayload>;
    try {
      deposit = readDepositEffectPayload(input);
    } catch (error) {
      throw new InvalidPolicyGateEffectError(
        error instanceof Error ? error.message : "The Deposit is invalid.",
      );
    }
    if (!(await deps.projects.getByTenantAndId(input.tenantId, deposit.projectId))) {
      throw new InvalidPolicyGateEffectError("The Project no longer exists.");
    }
    return { projectId: deposit.projectId, amount: deposit.amount };
  };

  // Reads only AgencyOS records; never a provider.
  const resolve = async (input: PolicyGateEffectInput): Promise<Effect> => {
    switch (input.actionType) {
      case "client_email":
        return { provider: "resend", email: readEmailPayload(input.payload) };
      case "sow_send":
        return { provider: "resend", email: readStoredSow(input.payload) };
      case "invoice_or_deposit":
        return { provider: "stripe", deposit: await readDeposit(input) };
      default: {
        const _exhaustive: never = input.actionType;
        return _exhaustive;
      }
    }
  };

  return {
    resolveRequest: async (input) => {
      if (input.actionType !== "sow_send") return input.payload;
      let email: Email;
      try {
        email = await readSow(input);
      } catch (error) {
        if (error instanceof InvalidPolicyGateEffectError) {
          throw new InvalidPolicyGateRequestError(error.reason);
        }
        throw error;
      }
      // What approval sends, fixed now so the approver sees it and a later
      // change to the Client or the artifact cannot change it. The marker
      // comes last, so nothing the request carried can stand in for it.
      return { ...input.payload, to: email.to, subject: email.subject, body: email.body,
        clientId: email.clientId, [SOW_SNAPSHOT_KEY]: SOW_SNAPSHOT_VERSION };
    },
    prepare: async (input) => {
      const effect = await resolve(input);
      checkProviderSettings(PROVIDER[input.actionType], deps.env);
      if (effect.provider === "stripe") {
        try {
          await deps.depositRequests.ready();
        } catch (error) {
          // Only the class: a database error message can carry a host or connection string.
          console.error(
            `[policy-gates] Deposit request store not ready: ${error instanceof Error ? error.name : "unknown error"}`,
          );
          throw new PolicyGateStoreUnavailableError("the Deposit request", error);
        }
      }
    },
    run: async (input): Promise<PolicyGateEffectReference> => {
      const effect = await resolve(input);
      const idempotencyKey = policyGateIdempotencyKey(input.gateId);

      switch (effect.provider) {
        case "resend": {
          // https://resend.com/docs/api-reference/emails/send-email
          const sent = await deps.resend().sendEmail({ ...effect.email, idempotencyKey });
          return { provider: "resend", id: sent.id };
        }
        case "stripe": {
          // https://docs.stripe.com/api/checkout/sessions/create
          const session = await deps.stripe().createCheckoutSession({
            tenantId: input.tenantId,
            projectId: effect.deposit.projectId,
            amount: effect.deposit.amount,
            currency: "usd",
            gateId: input.gateId,
            idempotencyKey,
          });
          const reference: PolicyGateEffectReference = { provider: "stripe", id: session.id, url: session.url };
          // The webhook credits what is stored here. Without it the session
          // exists but cannot be matched, so the gate is left unknown.
          try {
            await deps.depositRequests.create({
              tenantId: input.tenantId,
              projectId: effect.deposit.projectId,
              gateId: input.gateId,
              sessionId: session.id,
              url: session.url,
              amount: effect.deposit.amount,
              currency: "usd",
              expiresAt: session.expiresAt,
            });
          } catch (error) {
            throw new PolicyGateEffectUnrecordedError(reference, error);
          }
          return reference;
        }
        default: {
          const _exhaustive: never = effect;
          return _exhaustive;
        }
      }
    },
  };
};
