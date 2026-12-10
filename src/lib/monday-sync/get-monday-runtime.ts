import { createMongooseAgentActionLogRepository } from "@/lib/agent-action-logs/mongoose-agent-action-log-repository";
import { connectMongo } from "@/lib/db/mongodb";
import { getSlackNotifier } from "@/lib/slack/get-slack-notifier";
import { createNotifyingSyncLogRepository } from "@/lib/slack/notifying-sync-log-repository";
import { createMongooseTaskRepository } from "@/lib/tasks/mongoose-task-repository";
import type { TaskRepository } from "@/lib/tasks/task-repository";
import { createMongooseWebhookEventRepository } from "@/lib/webhooks/mongoose-webhook-event-repository";
import type { WebhookEventRepository } from "@/lib/webhooks/webhook-event-repository";
import { getMondayClient } from "./get-monday-client";
import type { MondayItem } from "./monday-client";
import { createMongooseSyncLogRepository } from "./mongoose-sync-log-repository";
import { syncTaskToMonday } from "./push-task-to-monday";
import type { SyncLogRepository } from "./sync-log-repository";

export type MondayRuntime = {
  tasks: TaskRepository;
  syncLogs: SyncLogRepository;
  events: WebhookEventRepository;
  /** Reads an item through the Monday.com API. */
  readItem: (itemId: string) => Promise<MondayItem>;
  /** Mirrors a saved Task to Monday.com when it is connected. Never throws. */
  syncTask: ReturnType<typeof syncTaskToMonday>;
};

export const getMondayRuntime = async (): Promise<MondayRuntime> => {
  await connectMongo();
  const tasks = createMongooseTaskRepository();
  const syncLogs = createNotifyingSyncLogRepository(
    createMongooseSyncLogRepository(),
    getSlackNotifier(createMongooseAgentActionLogRepository()),
    "monday",
  );

  return {
    tasks,
    syncLogs,
    events: createMongooseWebhookEventRepository(),
    // With no field to change, the adapter reads the item instead of writing.
    readItem: (itemId) => getMondayClient().updateItem(itemId, {}),
    syncTask: syncTaskToMonday({ tasks, syncLogs, getMonday: getMondayClient }),
  };
};
