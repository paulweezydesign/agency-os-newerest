import { createMongooseAgentActionLogRepository } from "@/lib/agent-action-logs/mongoose-agent-action-log-repository";
import { connectMongo } from "@/lib/db/mongodb";
import { getSlackNotifier } from "@/lib/slack/get-slack-notifier";
import { createNotifyingSyncLogRepository } from "@/lib/slack/notifying-sync-log-repository";
import { createMongooseTaskRepository } from "@/lib/tasks/mongoose-task-repository";
import type { TaskRepository } from "@/lib/tasks/task-repository";
import { createMongooseWebhookEventRepository } from "@/lib/webhooks/mongoose-webhook-event-repository";
import type { WebhookEventRepository } from "@/lib/webhooks/webhook-event-repository";
import { getConnectedLinearClient, getLinearClient } from "./get-linear-client";
import { createMongooseSyncLogRepository } from "./mongoose-sync-log-repository";
import { syncTaskToLinear } from "./push-task-to-linear";
import type { SyncLogRepository } from "./sync-log-repository";

export type LinearRuntime = {
  tasks: TaskRepository;
  syncLogs: SyncLogRepository;
  events: WebhookEventRepository;
  /** The Linear user an AgencyOS assignee is mirrored to, through the Linear API. */
  findUserId: (name: string) => Promise<string | null>;
  /** Mirrors a saved Task to Linear when it is connected. Never throws. */
  syncTask: ReturnType<typeof syncTaskToLinear>;
};

export const getLinearRuntime = async (): Promise<LinearRuntime> => {
  await connectMongo();
  const tasks = createMongooseTaskRepository();
  const syncLogs = createNotifyingSyncLogRepository(
    createMongooseSyncLogRepository(),
    getSlackNotifier(createMongooseAgentActionLogRepository()),
    "linear",
  );

  return {
    tasks,
    syncLogs,
    events: createMongooseWebhookEventRepository(),
    findUserId: (name) => getLinearClient().findUserId(name),
    syncTask: syncTaskToLinear({ tasks, syncLogs, getLinear: getConnectedLinearClient }),
  };
};
