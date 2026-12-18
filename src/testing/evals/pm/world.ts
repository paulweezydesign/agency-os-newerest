import type { AgentActionLogRepository } from "@/lib/agent-action-logs/agent-action-log-repository";
import { createInMemoryAgentActionLogRepository } from "@/lib/agent-action-logs/agent-action-log-repository";
import type { AgentActionLogCreateInput } from "@/lib/agent-action-logs/schemas";
import { createSpawnService } from "@/lib/agents/spawn-service";
import { createInMemorySpawnedAgentRepository } from "@/lib/agents/spawned-agent-repository";
import { createInMemoryClientRepository } from "@/lib/clients/client-repository";
import { createClientService } from "@/lib/clients/client-service";
import { createInMemoryGitHubClient } from "@/lib/github/github-client.fake";
import { createInMemoryArtifactRepository } from "@/lib/project-artifacts/artifact-repository";
import { createArtifactService } from "@/lib/project-artifacts/artifact-service";
import { createInMemoryBudgetAlertRepository } from "@/lib/projects/budget-alert-repository";
import { createInMemoryProjectRepository } from "@/lib/projects/project-repository";
import { createProjectService } from "@/lib/projects/project-service";
import { createInMemoryTaskRepository } from "@/lib/tasks/task-repository";
import type { Task, TaskStatus } from "@/lib/tasks/schemas";
import { createTaskService } from "@/lib/tasks/task-service";
import type { ProjectManagerAgentDeps } from "@/mastra/agents/project-manager";
import { PROJECT_MANAGER_AGENT_NAME } from "@/mastra/tools/task-tools";

export const EVAL_TENANT = "tenant-eval";

/** What a scenario starts with: Clients, their Projects, saved documents and Tasks. */
export type WorldSeed = {
  clients: {
    name: string;
    projects: {
      /** How checks refer to this Project. */
      key: string;
      name: string;
      brief?: string;
      sow?: string;
      tasks?: { title: string; status?: TaskStatus; assignee?: string }[];
    }[];
  }[];
};

/** One tool call the Project Manager made, as its tool logged it. */
export type ToolCall = {
  toolName: string;
  input: Record<string, unknown>;
  output: unknown;
  status: string;
  projectId?: string;
};

export type World = {
  deps: ProjectManagerAgentDeps;
  /** Project key → projectId. */
  projectIds: Record<string, string>;
  /** Every tool call the Project Manager made, in order. */
  toolCalls: ToolCall[];
  tasksOf: (projectKey: string) => Promise<Task[]>;
  allProjectIds: () => string[];
};

/** Keeps the Project Manager's own tool entries in call order. */
const recording = (
  inner: AgentActionLogRepository,
  calls: ToolCall[],
): AgentActionLogRepository => ({
  ...inner,
  append: async (input: AgentActionLogCreateInput) => {
    // Services log as the actor too ("tasks.create"); tool names have no dot.
    if (input.agentName === PROJECT_MANAGER_AGENT_NAME && !input.toolName.includes(".")) {
      calls.push({
        toolName: input.toolName,
        input: (input.input ?? {}) as Record<string, unknown>,
        output: input.output,
        status: input.status,
        projectId: input.projectId ?? undefined,
      });
    }
    return inner.append(input);
  },
});

/** An in-memory AgencyOS with the seed in it: nothing touches MongoDB, GitHub or OpenAI. */
export const buildWorld = async (seed: WorldSeed): Promise<World> => {
  const toolCalls: ToolCall[] = [];
  const actionLogs = recording(createInMemoryAgentActionLogRepository(), toolCalls);
  const clientService = createClientService(createInMemoryClientRepository());
  const projectService = createProjectService(
    createInMemoryProjectRepository(),
    clientService,
    createInMemoryBudgetAlertRepository(),
  );
  const taskService = createTaskService(
    createInMemoryTaskRepository(),
    projectService,
    actionLogs,
  );
  const artifactService = createArtifactService(
    createInMemoryArtifactRepository(),
    projectService,
    actionLogs,
    { request: async () => { throw new Error("No web requests in evals"); } } as never,
  );
  const spawnService = createSpawnService(
    createInMemorySpawnedAgentRepository(),
    projectService,
    actionLogs,
  );

  const projectIds: Record<string, string> = {};
  for (const clientSeed of seed.clients) {
    const client = await clientService.create({ tenantId: EVAL_TENANT, name: clientSeed.name });
    for (const p of clientSeed.projects) {
      const project = await projectService.create({
        tenantId: EVAL_TENANT,
        clientId: client.id,
        name: p.name,
        budget: 10000,
        timelineStart: "2026-12-01",
        timelineEnd: "2027-02-01",
      });
      projectIds[p.key] = project.id;
      const write = {
        tenantId: EVAL_TENANT,
        projectId: project.id,
        correlationId: "eval-seed",
        actorName: "admin",
      };
      if (p.brief) {
        await artifactService.createProjectBrief({ ...write, title: `${p.name} brief`, body: p.brief });
      }
      if (p.sow) {
        await artifactService.generateSOW({ ...write, title: `${p.name} SOW`, body: p.sow });
      }
      for (const t of p.tasks ?? []) {
        const task = await taskService.create({ ...write, title: t.title, assignee: t.assignee });
        if (t.status && t.status !== "todo") {
          await taskService.update({ ...write, taskId: task.id, status: t.status });
        }
      }
    }
  }
  // Seeding logs as "admin", so nothing above is a Project Manager call.
  toolCalls.length = 0;

  return {
    deps: {
      taskService,
      actionLogs,
      projectService,
      clientService,
      artifactService,
      spawnService,
      github: createInMemoryGitHubClient(),
    },
    projectIds,
    toolCalls,
    tasksOf: (key) => taskService.listByProject(EVAL_TENANT, projectIds[key]),
    allProjectIds: () => Object.values(projectIds),
  };
};
