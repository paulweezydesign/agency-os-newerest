import { createMongooseAgentActionLogRepository } from "@/lib/agent-action-logs/mongoose-agent-action-log-repository";
import { connectMongo } from "@/lib/db/mongodb";
import { createMongooseProjectRepository } from "@/lib/projects/mongoose-project-repository";
import { createMongooseDepositRequestRepository } from "@/lib/stripe/deposit-request-mongoose-repository";
import type { StripeWebhookRuntime } from "@/lib/stripe/webhook-api";
import { createMongooseWebhookEventRepository } from "@/lib/webhooks/mongoose-webhook-event-repository";

export const getStripeWebhookRuntime = async (): Promise<StripeWebhookRuntime> => {
  await connectMongo();
  return {
    events: createMongooseWebhookEventRepository(),
    depositRequests: createMongooseDepositRequestRepository(),
    projects: createMongooseProjectRepository(),
    actionLogs: createMongooseAgentActionLogRepository(),
  };
};
