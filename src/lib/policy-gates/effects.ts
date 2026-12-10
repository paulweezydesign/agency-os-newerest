import type { ClientRepository } from "@/lib/clients/client-repository";
import type { ResendClient } from "@/lib/email/resend-client";
import {
  notConfiguredError,
  readIntegration,
  type EnvSource,
} from "@/lib/integrations/registry";
import type { ArtifactRepository } from "@/lib/project-artifacts/artifact-repository";
import type { ProjectRepository } from "@/lib/projects/project-repository";
import type { DepositRequestRepository } from "@/lib/stripe/deposit-request-repository";
import { readDepositEffectPayload } from "@/lib/stripe/deposit-service";
import type { StripeClient } from "@/lib/stripe/stripe-client";
import {
  InvalidPolicyGateEffectError,
  PolicyGateEffectUnrecordedError,
  PolicyGateNotConnectedError,
  type PolicyGateEffectInput,
  type PolicyGateEffectPreparer,
  type PolicyGateEffectRunner,
} from "./policy-gate-service";
import type { PolicyGateActionType, PolicyGateEffectReference } from "./schemas";

export type PolicyGateEffectDeps = {
  /** Called only after the gate is claimed. */
  resend: () => ResendClient;
  /** Called only after the gate is claimed. */
  stripe: () => Pick<StripeClient, "createCheckoutSession">;
  artifacts: Pick<ArtifactRepository, "getByTenantAndId">;
  projects: Pick<ProjectRepository, "getByTenantAndId">;
  clients: Pick<ClientRepository, "getByTenantAndId">;
  depositRequests: Pick<DepositRequestRepository, "create">;
  env?: EnvSource;
};

export type PolicyGateEffects = {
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

const MAX_ADDRESS_LENGTH = 320;

// The Resend adapter's own recipient rule (src/lib/email/resend-http-client.ts):
// one mailbox, no display name, no list separators, whitespace or control
// characters. Applied before the claim so the adapter never refuses after it.
const ADDRESS =
  /^[^\s\x00-\x1f\x7f@<>()[\]\\,;:"]+@[^\s\x00-\x1f\x7f@<>()[\]\\,;:"]+\.[^\s\x00-\x1f\x7f@<>()[\]\\,;:"]+$/;

const readRecipient = (value: unknown, label: string): string => {
  const to = typeof value === "string" ? value.trim() : "";
  if (to.length > MAX_ADDRESS_LENGTH || !ADDRESS.test(to)) {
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

export const createPolicyGateEffects = (
  deps: PolicyGateEffectDeps,
): PolicyGateEffects => {
  const readSow = async ({ tenantId, payload, projectId: gateProjectId }: PolicyGateEffectInput): Promise<Email> => {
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
        return { provider: "resend", email: await readSow(input) };
      case "invoice_or_deposit":
        return { provider: "stripe", deposit: await readDeposit(input) };
      default: {
        const _exhaustive: never = input.actionType;
        return _exhaustive;
      }
    }
  };

  return {
    prepare: async (input) => {
      await resolve(input);
      const provider = PROVIDER[input.actionType];
      if (!readIntegration(provider, deps.env).configured) {
        throw new PolicyGateNotConnectedError(notConfiguredError(provider, deps.env));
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
