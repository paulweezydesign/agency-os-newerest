import { createMongooseAgentActionLogRepository } from "@/lib/agent-action-logs/mongoose-agent-action-log-repository";
import { connectMongo } from "@/lib/db/mongodb";
import { getResendClient } from "@/lib/email/get-resend-client";
import { getSlackClient } from "@/lib/slack/get-slack-client";
import { createSlackNotifier } from "@/lib/slack/notify";
import { createStripeAwareEffectRunner, readDepositEffectPayload } from "@/lib/stripe/deposit-service";
import { getStripeClient } from "@/lib/stripe/get-stripe-client";
import {
  createResendAwareEffectRunner,
  getSharedDemoEffectStore,
  readEmailPayload,
} from "./demo-effects";
import { createMongoosePolicyGateRepository } from "./mongoose-policy-gate-repository";
import {
  createPolicyGateService,
  InvalidPolicyGateEffectError,
  type PolicyGateService,
} from "./policy-gate-service";

export const getPolicyGateService = async (): Promise<PolicyGateService> => {
  await connectMongo();
  const actionLogs = createMongooseAgentActionLogRepository();
  // Provider construction is lazy: persisted dryRun gates never touch factories,
  // even when credentials exist. The domain service decides from persisted mode.
  return createPolicyGateService(
    createMongoosePolicyGateRepository(),
    actionLogs,
    async (input) => createStripeAwareEffectRunner({
      base: createResendAwareEffectRunner(getSharedDemoEffectStore(), getResendClient()),
      stripe: getStripeClient(),
    })(input),
    { notifyPolicyGate: async (input) => createSlackNotifier({ slack: getSlackClient(), actionLogs }).notifyPolicyGate(input) },
    (input) => {
      try {
        if (input.actionType === "client_email") readEmailPayload(input.payload);
        if (input.actionType === "invoice_or_deposit") readDepositEffectPayload(input);
      } catch (error) {
        throw new InvalidPolicyGateEffectError(error);
      }
    },
  );
};
