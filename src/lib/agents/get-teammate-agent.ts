import { createMongooseAgentActionLogRepository } from "@/lib/agent-action-logs/mongoose-agent-action-log-repository";
import { getExaClient } from "@/lib/exa/get-exa-client";
import type { EnvSource } from "@/lib/integrations/registry";
import { getKnowledgeBase } from "@/lib/rag/get-knowledge-base";
import {
  createTeammateAgent,
  type TeammateAgent,
} from "@/mastra/agents/teammates";
import { isAgentMemoryEnabled, loadAgentMemory } from "./agent-memory";
import { requireAgentChatModel } from "./project-manager-chat-api";
import { isSeedTeammateRole, type SeedTeammateRole } from "./seed-roster";

const cache = new Map<SeedTeammateRole, TeammateAgent>();

const PIPELINE_ROLES = new Set(["prospector", "nurture", "onboarding"]);

export const getTeammateAgent = async (
  name: string,
  env: EnvSource = process.env,
): Promise<TeammateAgent | null> => {
  if (!isSeedTeammateRole(name)) {
    return null;
  }
  requireAgentChatModel(env);

  const cached = cache.get(name);
  if (cached) {
    return cached;
  }

  const actionLogs = createMongooseAgentActionLogRepository();
  const memory = await loadAgentMemory(env);
  const agent = createTeammateAgent(name, {
    actionLogs,
    memory,
    research:
      name === "research"
        ? {
            exa: getExaClient(),
            knowledgeBase: getKnowledgeBase(),
          }
        : undefined,
  });
  // Without the memory it should have, build again next time so memory comes back once the store is reachable.
  if (memory || !isAgentMemoryEnabled(env)) {
    cache.set(name, agent);
  }
  return agent;
};
