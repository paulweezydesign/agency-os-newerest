import { createTool } from "@mastra/core/tools";
import type { ToolExecutionContext } from "@mastra/core/tools";
import { z } from "zod";
import type { AgentActionLogRepository } from "@/lib/agent-action-logs/agent-action-log-repository";
import type { ClientService } from "@/lib/clients/client-service";
import type { ArtifactService } from "@/lib/project-artifacts/artifact-service";
import type { ProjectService } from "@/lib/projects/project-service";
import { taskStatusSchema, type Task } from "@/lib/tasks/schemas";
import type { TaskService } from "@/lib/tasks/task-service";
import { createReadProjectDocumentsTool } from "./project-brief-tools";
import { createFindProjectsTool } from "./project-lookup-tools";
import { createListTasksTool } from "./task-tools";
import { logUnwrittenErrorEntry } from "./unwritten-error-entry";

/** What a teammate needs to see its own work and the Projects it belongs to. */
export type TeammateWorkDeps = {
  taskService: Pick<TaskService, "listByProject" | "get" | "update">;
  projectService: Pick<ProjectService, "listByClient">;
  clientService: Pick<ClientService, "list">;
  artifactService?: Pick<ArtifactService, "listByProject">;
};

type TeammateWorkToolDeps = TeammateWorkDeps & {
  actionLogs: AgentActionLogRepository;
  /** The teammate's own name: a seed role or a spawned teammate's "spawned:" id. */
  agentName: string;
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

export const listMyTasksInputSchema = z.object({
  projectId: z
    .string()
    .min(1)
    .optional()
    .describe("Only this Project's Tasks (its id from findProjects). Leave out for every Project."),
  includeDone: z
    .boolean()
    .optional()
    .describe("Also list Tasks already done. Leave out to list only open work."),
});

export type MyTask = Pick<Task, "id" | "title" | "description" | "status" | "updatedAt"> & {
  projectId: string;
  projectName: string;
  clientName: string;
};

export const createListMyTasksTool = ({
  taskService,
  projectService,
  clientService,
  actionLogs,
  agentName,
}: TeammateWorkToolDeps) =>
  createTool({
    id: "listMyTasks",
    description:
      "List the Tasks assigned to you, with their Project, Client and status. Call it first whenever the operator asks what you are working on, for a status update, or how you will approach your work. Never guess your assignments.",
    inputSchema: listMyTasksInputSchema,
    execute: async (input, context) => {
      const { tenantId, correlationId } = readRequestFields(context);
      const clients = await clientService.list(tenantId);
      const projects = (
        await Promise.all(
          clients.map(async (client) =>
            (await projectService.listByClient(tenantId, client.id)).map((project) => ({
              projectId: project.id,
              projectName: project.name,
              clientName: client.name,
            })),
          ),
        )
      )
        .flat()
        .filter((project) => !input.projectId || project.projectId === input.projectId);

      const perProject = await Promise.all(
        projects.map(async (project) =>
          (await taskService.listByProject(tenantId, project.projectId))
            .filter((task) => task.assignee === agentName)
            .filter((task) => input.includeDone || task.status !== "done")
            .map(
              (task): MyTask => ({
                id: task.id,
                title: task.title,
                description: task.description,
                status: task.status,
                updatedAt: task.updatedAt,
                ...project,
              }),
            ),
        ),
      );
      const tasks = perProject.flat();

      await actionLogs.append({
        tenantId,
        agentName,
        toolName: "listMyTasks",
        input,
        output: { tasks: tasks.map(({ id, title, status }) => ({ id, title, status })) },
        status: "success",
        correlationId,
        ...(input.projectId ? { projectId: input.projectId } : {}),
      });

      return { tasks };
    },
  });

export const updateMyTaskInputSchema = z.object({
  taskId: z.string().min(1).describe("The Task's id from listMyTasks."),
  status: taskStatusSchema.describe(
    "todo, in_progress once you start, or done when the work is finished.",
  ),
});

export class NotYourTaskError extends Error {
  override name = "NotYourTaskError";
}

export const createUpdateMyTaskTool = ({
  taskService,
  actionLogs,
  agentName,
}: TeammateWorkToolDeps) =>
  createTool({
    id: "updateMyTask",
    description:
      "Move one of your own Tasks to todo, in_progress or done in the AgencyOS system of record. Only Tasks assigned to you; the Project Manager reassigns work.",
    inputSchema: updateMyTaskInputSchema,
    execute: async (input, context) => {
      const { tenantId, correlationId } = readRequestFields(context);
      const current = await taskService.get(tenantId, input.taskId);
      if (!current || current.assignee !== agentName) {
        const error = new NotYourTaskError(
          current
            ? "That Task is not assigned to you; ask the Project Manager to reassign it."
            : "No Task has that id; call listMyTasks for your Tasks' ids.",
        );
        await actionLogs.append({
          tenantId,
          agentName,
          toolName: "updateMyTask",
          input,
          output: { error: error.message },
          status: "error",
          correlationId,
          taskId: input.taskId,
        }).catch(logUnwrittenErrorEntry(agentName, "updateMyTask", correlationId));
        throw error;
      }

      const task = await taskService.update({
        tenantId,
        taskId: input.taskId,
        status: input.status,
        correlationId,
        actorName: agentName,
      });
      await actionLogs.append({
        tenantId,
        agentName,
        toolName: "updateMyTask",
        input,
        output: { task },
        status: "success",
        correlationId,
        projectId: task.projectId,
        taskId: task.id,
      });
      return { task };
    },
  });

/** The tools that let a teammate see and move its own work, and read its Projects. */
export const createTeammateWorkTools = (deps: TeammateWorkToolDeps) => ({
  listMyTasks: createListMyTasksTool(deps),
  updateMyTask: createUpdateMyTaskTool(deps),
  findProjects: createFindProjectsTool(deps),
  listTasks: createListTasksTool({
    taskService: deps.taskService,
    actionLogs: deps.actionLogs,
    agentName: deps.agentName,
  }),
  ...(deps.artifactService
    ? {
        readProjectDocuments: createReadProjectDocumentsTool({
          artifactService: deps.artifactService,
          actionLogs: deps.actionLogs,
          agentName: deps.agentName,
        }),
      }
    : {}),
});
