import { createMongooseAgentActionLogRepository } from "@/lib/agent-action-logs/mongoose-agent-action-log-repository";
import type { EnvSource } from "@/lib/integrations/registry";
import { createSpawnedTeammateAgent } from "@/mastra/agents/teammates";
import { getSpawnService } from "./get-spawn-service";
import { loadAgentMemory } from "./agent-memory";
import { getTeammateWorkDeps } from "./get-teammate-agent";
import { requireAgentChatModel } from "./project-manager-chat-api";

export const getSpawnedTeammateAgent = async (
  tenantId: string,
  agentId: string,
  env: EnvSource = process.env,
) => {
  if (!agentId.startsWith("spawned:")) {
    return null;
  }
  requireAgentChatModel(env);

  const spawnService = await getSpawnService();
  const record = await spawnService.getByTenantAndId(tenantId, agentId);
  if (!record) {
    return null;
  }

  return createSpawnedTeammateAgent(
    {
      id: record.id,
      specialization: record.specialization,
      justification: record.justification,
    },
    {
      actionLogs: createMongooseAgentActionLogRepository(),
      memory: await loadAgentMemory(env),
      work: await getTeammateWorkDeps(),
    },
  );
};
