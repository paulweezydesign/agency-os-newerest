import { connectMongo } from "@/lib/db/mongodb";
import type { AgentActionLogRepository } from "./agent-action-log-repository";
import { createMongooseAgentActionLogRepository } from "./mongoose-agent-action-log-repository";

/** The audit log in MongoDB, connected and ready to read or append. */
export const getAgentActionLogRepository = async (): Promise<AgentActionLogRepository> => {
  await connectMongo();
  return createMongooseAgentActionLogRepository();
};
