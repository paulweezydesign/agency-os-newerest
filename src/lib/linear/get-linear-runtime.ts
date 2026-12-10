import { createMongooseAgentActionLogRepository } from "@/lib/agent-action-logs/mongoose-agent-action-log-repository";
import { connectMongo } from "@/lib/db/mongodb";
import { getSlackNotifier } from "@/lib/slack/get-slack-notifier";
import { createMongooseTaskRepository } from "@/lib/tasks/mongoose-task-repository";
import type { TaskRepository } from "@/lib/tasks/task-repository";
import { createMongooseWebhookEventRepository } from "@/lib/webhooks/mongoose-webhook-event-repository";
import type { WebhookEventRepository } from "@/lib/webhooks/webhook-event-repository";
import { getLinearClient } from "./get-linear-client";
import { createMongooseSyncLogRepository } from "./mongoose-sync-log-repository";
import { createNotifyingLinearSyncLogRepository } from "./notifying-sync-log-repository";
import { syncTaskToLinear } from "./push-task-to-linear";
import type { SyncLogRepository } from "./sync-log-repository";

export type LinearRuntime = {
  tasks: TaskRepository;
  syncLogs: SyncLogRepository;
  events: WebhookEventRepository;
  /** Mirrors a saved Task to Linear when it is connected. Never throws. */
  syncTask: ReturnType<typeof syncTaskToLinear>;
};

export const getLinearRuntime = async (): Promise<LinearRuntime> => {
  await connectMongo();
  const tasks = createMongooseTaskRepository();
  const syncLogs = createNotifyingLinearSyncLogRepository(
    createMongooseSyncLogRepository(),
    getSlackNotifier(createMongooseAgentActionLogRepository()),
  );

  return {
    tasks,
    syncLogs,
    events: createMongooseWebhookEventRepository(),
    syncTask: syncTaskToLinear({ tasks, syncLogs, getLinear: getLinearClient }),
  };
};
