import { connectMongo } from "@/lib/db/mongodb";
import type { AgentActionLogRepository } from "./agent-action-log-repository";
import { createMongooseAgentActionLogRepository } from "./mongoose-agent-action-log-repository";

export const getAgentActionLogRepository = async (): Promise<AgentActionLogRepository> => {
  await connectMongo();
  return createMongooseAgentActionLogRepository();
};
