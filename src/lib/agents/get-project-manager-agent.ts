import { createMongooseAgentActionLogRepository } from "@/lib/agent-action-logs/mongoose-agent-action-log-repository";
import { getClientService } from "@/lib/clients/get-client-service";
import { getArtifactService } from "@/lib/project-artifacts/get-artifact-service";
import { getGitHubClient } from "@/lib/github/get-github-client";
import type { EnvSource } from "@/lib/integrations/registry";
import { getProjectService } from "@/lib/projects/get-project-service";
import { getTaskService } from "@/lib/tasks/get-task-service";
import {
  createProjectManagerAgent,
  type ProjectManagerAgent,
} from "@/mastra/agents/project-manager";
import { isAgentMemoryEnabled, loadAgentMemory } from "./agent-memory";
import { getSpawnService } from "./get-spawn-service";
import { requireAgentChatModel } from "./project-manager-chat-api";

let cached: ProjectManagerAgent | null = null;

export const getProjectManagerAgent = async (
  env: EnvSource = process.env,
): Promise<ProjectManagerAgent> => {
  requireAgentChatModel(env);
  if (cached) {
    return cached;
  }

  const taskService = await getTaskService();
  const projectService = await getProjectService();
  const spawnService = await getSpawnService();
  const clientService = await getClientService();
  const artifactService = await getArtifactService();
  const actionLogs = createMongooseAgentActionLogRepository();
  const memory = await loadAgentMemory(env);

  const agent = createProjectManagerAgent({
    taskService,
    actionLogs,
    projectService,
    clientService,
    artifactService,
    github: getGitHubClient(),
    spawnService,
    memory,
  });
  // Without the memory it should have, build again next time so memory comes back once the store is reachable.
  if (memory || !isAgentMemoryEnabled(env)) {
    cached = agent;
  }
  return agent;
};
