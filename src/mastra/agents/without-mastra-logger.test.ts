import { noopLogger } from "@mastra/core/logger";
import { describe, expect, it } from "vitest";
import { createInMemoryAgentActionLogRepository } from "@/lib/agent-action-logs/agent-action-log-repository";
import { SEED_TEAMMATE_ROLES } from "@/lib/agents/seed-roster";
import { createInMemoryClientRepository } from "@/lib/clients/client-repository";
import { createClientService } from "@/lib/clients/client-service";
import { createInMemoryGitHubClient } from "@/lib/github/github-client.fake";
import { createInMemoryBudgetAlertRepository } from "@/lib/projects/budget-alert-repository";
import { createInMemoryProjectRepository } from "@/lib/projects/project-repository";
import { createProjectService } from "@/lib/projects/project-service";
import { createInMemoryTaskRepository } from "@/lib/tasks/task-repository";
import { createTaskService } from "@/lib/tasks/task-service";
import { createProjectManagerAgent } from "./project-manager";
import { createAllSeedTeammateAgents, createSpawnedTeammateAgent } from "./teammates";

// Mastra keeps the logger on a protected field; read it to check the wiring.
const loggerOf = (agent: object) => (agent as { logger?: unknown }).logger;

describe("chat agents keep provider errors out of the server log", () => {
  it("silences Mastra's logger on the Project Manager", () => {
    const actionLogs = createInMemoryAgentActionLogRepository();
    const clients = createClientService(createInMemoryClientRepository());
    const projectService = createProjectService(
      createInMemoryProjectRepository(),
      clients,
      createInMemoryBudgetAlertRepository(),
    );
    const taskService = createTaskService(
      createInMemoryTaskRepository(),
      projectService,
      actionLogs,
    );
    const agent = createProjectManagerAgent({
      taskService,
      actionLogs,
      projectService,
      github: createInMemoryGitHubClient(),
    });
    expect(loggerOf(agent)).toBe(noopLogger);
  });

  it("silences Mastra's logger on every seed teammate and a spawned teammate", () => {
    const actionLogs = createInMemoryAgentActionLogRepository();
    const agents = createAllSeedTeammateAgents({ actionLogs });
    for (const role of SEED_TEAMMATE_ROLES) {
      expect(loggerOf(agents[role])).toBe(noopLogger);
    }
    const spawned = createSpawnedTeammateAgent(
      { id: "spawned:spawn-1", specialization: "motion-design", justification: "Need motion" },
      { actionLogs },
    );
    expect(loggerOf(spawned)).toBe(noopLogger);
  });
});
