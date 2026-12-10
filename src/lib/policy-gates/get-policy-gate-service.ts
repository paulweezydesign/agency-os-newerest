import { createMongooseAgentActionLogRepository } from "@/lib/agent-action-logs/mongoose-agent-action-log-repository";
import { createMongooseClientRepository } from "@/lib/clients/mongoose-client-repository";
import { connectMongo } from "@/lib/db/mongodb";
import { getResendClient } from "@/lib/email/get-resend-client";
import { createMongooseArtifactRepository } from "@/lib/project-artifacts/mongoose-artifact-repository";
import { createMongooseProjectRepository } from "@/lib/projects/mongoose-project-repository";
import { getSlackNotifier } from "@/lib/slack/get-slack-notifier";
import { createMongooseDepositRequestRepository } from "@/lib/stripe/deposit-request-mongoose-repository";
import { getStripeClient } from "@/lib/stripe/get-stripe-client";
import { createPolicyGateEffects } from "./effects";
import { createMongoosePolicyGateRepository } from "./mongoose-policy-gate-repository";
import {
  createPolicyGateService,
  type PolicyGateService,
} from "./policy-gate-service";

export const getPolicyGateService = async (): Promise<PolicyGateService> => {
  await connectMongo();
  const actionLogs = createMongooseAgentActionLogRepository();
  // Provider clients are built only after a live gate is claimed; persisted
  // dryRun gates never touch a provider factory, even when credentials exist.
  const effects = createPolicyGateEffects({
    resend: getResendClient,
    stripe: getStripeClient,
    artifacts: createMongooseArtifactRepository(),
    projects: createMongooseProjectRepository(),
    clients: createMongooseClientRepository(),
    depositRequests: createMongooseDepositRequestRepository(),
  });
  return createPolicyGateService(
    createMongoosePolicyGateRepository(),
    actionLogs,
    effects.run,
    { notifyPolicyGate: (input) => getSlackNotifier(actionLogs).notifyPolicyGate(input) },
    effects.prepare,
    effects.resolveRequest,
  );
};
