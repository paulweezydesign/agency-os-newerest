import { createTool } from "@mastra/core/tools";
import type { ToolExecutionContext } from "@mastra/core/tools";
import { z } from "zod";
import type { AgentActionLogRepository } from "@/lib/agent-action-logs/agent-action-log-repository";
import type { ClientService } from "@/lib/clients/client-service";
import type { ProjectService } from "@/lib/projects/project-service";
import { PROJECT_MANAGER_AGENT_NAME } from "./task-tools";

export const findProjectsInputSchema = z.object({
  query: z
    .string()
    .trim()
    .optional()
    .describe(
      "Words from the Project or Client name, such as \"brand refresh\". Leave out to list every Project.",
    ),
});

export type ProjectLookupToolDeps = {
  clientService: Pick<ClientService, "list">;
  projectService: Pick<ProjectService, "listByClient">;
  actionLogs: AgentActionLogRepository;
};

export type FoundProject = {
  projectId: string;
  name: string;
  clientId: string;
  clientName: string;
};

const readRequestFields = (context?: ToolExecutionContext) => {
  const tenantId = context?.requestContext?.get("tenantId");
  const correlationId = context?.requestContext?.get("correlationId");
  if (typeof tenantId !== "string" || tenantId.length === 0) {
    throw new Error("requestContext.tenantId is required");
  }
  if (typeof correlationId !== "string" || correlationId.length === 0) {
    throw new Error("requestContext.correlationId is required");
  }
  return { tenantId, correlationId };
};

const normalize = (value: string) =>
  value.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

/** Every word of the query appears in the Project or Client name. */
const matches = (project: FoundProject, query: string) => {
  const haystack = normalize(`${project.name} ${project.clientName}`);
  return normalize(query)
    .split(" ")
    .filter(Boolean)
    .every((word) => haystack.includes(word));
};

export const createFindProjectsTool = ({
  clientService,
  projectService,
  actionLogs,
}: ProjectLookupToolDeps) =>
  createTool({
    id: "findProjects",
    description:
      "Find Projects in AgencyOS by Project or Client name and return their projectId. Call this before listTasks, createTask or openPullRequestFromTask whenever you do not already have the projectId; never guess one from a name.",
    inputSchema: findProjectsInputSchema,
    execute: async (input, context) => {
      const { tenantId, correlationId } = readRequestFields(context);
      const clients = await clientService.list(tenantId);
      const perClient = await Promise.all(
        clients.map(async (client) =>
          (await projectService.listByClient(tenantId, client.id)).map(
            (project): FoundProject => ({
              projectId: project.id,
              name: project.name,
              clientId: client.id,
              clientName: client.name,
            }),
          ),
        ),
      );
      const all = perClient.flat();
      const query = input.query ?? "";
      const projects = query ? all.filter((p) => matches(p, query)) : all;

      await actionLogs.append({
        tenantId,
        agentName: PROJECT_MANAGER_AGENT_NAME,
        toolName: "findProjects",
        input,
        output: { projects },
        status: "success",
        correlationId,
      });

      return { projects };
    },
  });

export const createProjectManagerLookupTools = (deps: ProjectLookupToolDeps) => ({
  findProjects: createFindProjectsTool(deps),
});
