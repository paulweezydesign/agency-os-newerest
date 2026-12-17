import type { MastraCompositeStore } from "@mastra/core/storage";
import { Mastra } from "@mastra/core";
import {
  createProjectManagerAgent,
  type ProjectManagerAgentDeps,
} from "./agents/project-manager";
import { createSeedTeammateAgents } from "./agents/teammates";
import { createProjectManagerGithubTools } from "./tools/github-tools";
import { createProjectManagerBriefTools } from "./tools/project-brief-tools";
import { createProjectManagerLookupTools } from "./tools/project-lookup-tools";
import { createProjectManagerSpawnTools } from "./tools/spawn-tools";
import { createProjectManagerTaskTools } from "./tools/task-tools";
import { createClientPipelineWorkflow } from "./workflows/client-pipeline";

export type CreateMastraAppOptions = {
  storage?: MastraCompositeStore;
  projectManagerDeps?: ProjectManagerAgentDeps;
};

/**
 * Mastra app seam for AgencyOS.
 * Registers PM + seed teammates when deps are provided.
 */
export const createMastraApp = (options: CreateMastraAppOptions = {}) => {
  const { projectManagerDeps } = options;
  const workflows = { clientPipeline: createClientPipelineWorkflow() };

  if (!projectManagerDeps) {
    return new Mastra({
      agents: {},
      tools: {},
      workflows,
      storage: options.storage,
    });
  }

  const tools = {
    ...createProjectManagerTaskTools(projectManagerDeps),
    ...createProjectManagerGithubTools(projectManagerDeps),
    ...(projectManagerDeps.clientService
      ? createProjectManagerLookupTools({
          ...projectManagerDeps,
          clientService: projectManagerDeps.clientService,
        })
      : {}),
    ...(projectManagerDeps.artifactService
      ? createProjectManagerBriefTools({
          ...projectManagerDeps,
          artifactService: projectManagerDeps.artifactService,
        })
      : {}),
    ...(projectManagerDeps.spawnService
      ? createProjectManagerSpawnTools({
          spawnService: projectManagerDeps.spawnService,
        })
      : {}),
  };
  const projectManager = createProjectManagerAgent(projectManagerDeps);
  const teammates = createSeedTeammateAgents({
    actionLogs: projectManagerDeps.actionLogs,
  });

  return new Mastra({
    agents: {
      projectManager,
      ...teammates,
    },
    tools,
    workflows,
    storage: options.storage,
    // Registering an agent gives it this instance's logger in place of its no-op
    // one, and that logger prints a failed model call's whole error.
    logger: false,
  });
};

export const mastra = createMastraApp();

export { createProjectManagerAgent } from "./agents/project-manager";
export { PROJECT_MANAGER_INSTRUCTIONS } from "./agents/project-manager";
export {
  PROJECT_MANAGER_AGENT_NAME,
  createProjectManagerTaskTools,
} from "./tools/task-tools";
export { createProjectManagerGithubTools } from "./tools/github-tools";
export { createProjectManagerSpawnTools } from "./tools/spawn-tools";
export { createSeedTeammateAgents } from "./agents/teammates";
