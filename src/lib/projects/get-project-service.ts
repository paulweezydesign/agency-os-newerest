import { createMongooseAgentActionLogRepository } from "@/lib/agent-action-logs/mongoose-agent-action-log-repository";
import { getClientService } from "@/lib/clients/get-client-service";
import { connectMongo } from "@/lib/db/mongodb";
import { getSlackNotifier } from "@/lib/slack/get-slack-notifier";
import { createMongooseBudgetAlertRepository } from "./mongoose-budget-alert-repository";
import { createMongooseProjectRepository } from "./mongoose-project-repository";
import { createProjectService, type ProjectService } from "./project-service";

export const getProjectService = async (): Promise<ProjectService> => {
  await connectMongo();
  const clients = await getClientService();
  const actionLogs = createMongooseAgentActionLogRepository();

  return createProjectService(
    createMongooseProjectRepository(),
    clients,
    createMongooseBudgetAlertRepository(),
    getSlackNotifier(actionLogs),
    actionLogs,
  );
};
