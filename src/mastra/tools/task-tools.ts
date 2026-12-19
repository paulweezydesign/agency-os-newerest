import { createTool } from "@mastra/core/tools";
import type { ToolExecutionContext } from "@mastra/core/tools";
import { z } from "zod";
import type { AgentActionLogRepository } from "@/lib/agent-action-logs/agent-action-log-repository";
import {
  isSeedTeammateRole,
  SEED_TEAMMATE_ROLES,
} from "@/lib/agents/seed-roster";
import type { TaskService } from "@/lib/tasks/task-service";

export const PROJECT_MANAGER_AGENT_NAME = "project-manager";

const PROJECT_ID_HINT =
  "The Project's id from findProjects, not its name.";

export const listTasksInputSchema = z.object({
  projectId: z.string().min(1, "projectId is required").describe(PROJECT_ID_HINT),
});

const ASSIGNEE_HINT = `A teammate: one of ${SEED_TEAMMATE_ROLES.join(", ")}, or a spawned teammate's "spawned:" name.`;

/** A seed teammate role or a spawned teammate. */
export const teammateAssigneeSchema = z
  .string()
  .trim()
  .refine(
    (value) => isSeedTeammateRole(value) || /^spawned:[^\s]{1,200}$/.test(value),
    `Assign to a teammate: ${SEED_TEAMMATE_ROLES.join(", ")}, or a spawned: teammate`,
  )
  .describe(ASSIGNEE_HINT);

export const createTaskToolInputSchema = z.object({
  projectId: z.string().min(1, "projectId is required").describe(PROJECT_ID_HINT),
  title: z.string().trim().min(1, "Task title is required"),
  description: z.string().trim().optional(),
  assignee: teammateAssigneeSchema.optional(),
});

export const assignTaskInputSchema = z.object({
  taskId: z.string().min(1, "taskId is required").describe("The Task's id from listTasks or createTask."),
  assignee: teammateAssigneeSchema,
});

const sameTitle = (a: string, b: string) =>
  a.trim().toLowerCase().replace(/\s+/g, " ") === b.trim().toLowerCase().replace(/\s+/g, " ");

export type ProjectManagerTaskToolDeps = {
  taskService: TaskService;
  actionLogs: AgentActionLogRepository;
};

/** Alias kept for existing call sites. */
export type ProjectManagerToolDeps = ProjectManagerTaskToolDeps;

type ToolRequestFields = {
  tenantId: string;
  correlationId: string;
};

const readRequestFields = (
  context?: ToolExecutionContext,
): ToolRequestFields => {
  const requestContext = context?.requestContext;
  const tenantId = requestContext?.get("tenantId");
  const correlationId = requestContext?.get("correlationId");

  if (typeof tenantId !== "string" || tenantId.length === 0) {
    throw new Error("requestContext.tenantId is required");
  }

  if (typeof correlationId !== "string" || correlationId.length === 0) {
    throw new Error("requestContext.correlationId is required");
  }

  return { tenantId, correlationId };
};

/**
 * A failed call's error entry that could not be written is only logged, so the
 * agent still gets the call's own error. Only the class: a database error
 * message can carry a host.
 */
const logUnwrittenErrorEntry =
  (toolName: string, correlationId: string) =>
  (error: unknown): void => {
    console.error(
      `[agents] ${PROJECT_MANAGER_AGENT_NAME} ${toolName} failed and its error entry was not written (correlation ${correlationId}): ${
        error instanceof Error ? error.name : "unknown error"
      }`,
    );
  };

export const createListTasksTool = ({
  taskService,
  actionLogs,
  agentName = PROJECT_MANAGER_AGENT_NAME,
}: {
  taskService: Pick<TaskService, "listByProject">;
  actionLogs: AgentActionLogRepository;
  agentName?: string;
}) =>
  createTool({
    id: "listTasks",
    description:
      "List Tasks for a project from the AgencyOS system of record. Use this to inspect work; do not invent task state.",
    inputSchema: listTasksInputSchema,
    execute: async (input, context) => {
      const { tenantId, correlationId } = readRequestFields(context);
      const tasks = await taskService.listByProject(tenantId, input.projectId);

      await actionLogs.append({
        tenantId,
        agentName,
        toolName: "listTasks",
        input,
        output: { tasks },
        status: "success",
        correlationId,
        projectId: input.projectId,
      });

      return { tasks };
    },
  });

export const createCreateTaskTool = ({
  taskService,
  actionLogs,
}: ProjectManagerTaskToolDeps) =>
  createTool({
    id: "createTask",
    description:
      "Create a Task in AgencyOS for a project, optionally assigned to a teammate. If the Project already has a Task with the same title, that Task is returned with existing: true and nothing is created. Orchestration only — never execute deliverable work yourself.",
    inputSchema: createTaskToolInputSchema,
    execute: async (input, context) => {
      const { tenantId, correlationId } = readRequestFields(context);

      try {
        const existing = (
          await taskService.listByProject(tenantId, input.projectId)
        ).find((task) => sameTitle(task.title, input.title));
        if (existing) {
          await actionLogs.append({
            tenantId,
            agentName: PROJECT_MANAGER_AGENT_NAME,
            toolName: "createTask",
            input,
            output: { task: existing, existing: true },
            status: "success",
            correlationId,
            projectId: input.projectId,
            taskId: existing.id,
          });
          return { task: existing, existing: true };
        }

        const task = await taskService.create({
          tenantId,
          projectId: input.projectId,
          title: input.title,
          description: input.description,
          assignee: input.assignee,
          correlationId,
          actorName: PROJECT_MANAGER_AGENT_NAME,
        });

        await actionLogs.append({
          tenantId,
          agentName: PROJECT_MANAGER_AGENT_NAME,
          toolName: "createTask",
          input,
          output: { task },
          status: "success",
          correlationId,
          projectId: input.projectId,
          taskId: task.id,
        });

        return { task };
      } catch (error) {
        await actionLogs.append({
          tenantId,
          agentName: PROJECT_MANAGER_AGENT_NAME,
          toolName: "createTask",
          input,
          output: {
            error: error instanceof Error ? error.message : "Unknown error",
          },
          status: "error",
          correlationId,
          projectId: input.projectId,
        }).catch(logUnwrittenErrorEntry("createTask", correlationId));
        throw error;
      }
    },
  });

export const createAssignTaskTool = ({
  taskService,
  actionLogs,
}: ProjectManagerTaskToolDeps) =>
  createTool({
    id: "assignTask",
    description:
      "Assign an existing Task to a teammate, or reassign it. Use it to hand out Tasks after listing or creating them.",
    inputSchema: assignTaskInputSchema,
    execute: async (input, context) => {
      const { tenantId, correlationId } = readRequestFields(context);
      try {
        const task = await taskService.update({
          tenantId,
          taskId: input.taskId,
          assignee: input.assignee,
          correlationId,
          actorName: PROJECT_MANAGER_AGENT_NAME,
        });
        await actionLogs.append({
          tenantId,
          agentName: PROJECT_MANAGER_AGENT_NAME,
          toolName: "assignTask",
          input,
          output: { task },
          status: "success",
          correlationId,
          projectId: task.projectId,
          taskId: task.id,
        });
        return { task };
      } catch (error) {
        await actionLogs.append({
          tenantId,
          agentName: PROJECT_MANAGER_AGENT_NAME,
          toolName: "assignTask",
          input,
          output: {
            error: error instanceof Error ? error.message : "Unknown error",
          },
          status: "error",
          correlationId,
          taskId: input.taskId,
        }).catch(logUnwrittenErrorEntry("assignTask", correlationId));
        throw error;
      }
    },
  });

export const createProjectManagerTaskTools = (
  deps: ProjectManagerTaskToolDeps,
) => ({
  listTasks: createListTasksTool(deps),
  createTask: createCreateTaskTool(deps),
  assignTask: createAssignTaskTool(deps),
});
