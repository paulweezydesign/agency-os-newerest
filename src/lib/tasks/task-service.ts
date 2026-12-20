import type { AgentActionLogRepository } from "@/lib/agent-action-logs/agent-action-log-repository";
import {
  appendWriteEntry,
  AuditEntryNotWrittenError,
} from "@/lib/agent-action-logs/write-entry";
import type { ProjectService } from "@/lib/projects/project-service";
import type { TaskRepository } from "./task-repository";
import {
  createTaskInputSchema,
  updateTaskInputSchema,
  type CreateTaskInput,
  type Task,
  type UpdateTaskInput,
} from "./schemas";

export class ProjectNotFoundError extends Error {
  constructor(message = "Project not found for tenant") {
    super(message);
    this.name = "ProjectNotFoundError";
  }
}

export class TaskNotFoundError extends Error {
  constructor(message = "Task not found for tenant") {
    super(message);
    this.name = "TaskNotFoundError";
  }
}

/**
 * A Task write is stored but its audit entry could not be written. The write
 * is kept, not taken back, and `task` is the Task as stored, so the trackers
 * can still be sent it.
 */
export class TaskSavedWithoutAuditEntryError extends AuditEntryNotWrittenError {
  constructor(
    readonly task: Task,
    unlogged: AuditEntryNotWrittenError,
  ) {
    super(unlogged.toolName, unlogged.undone, unlogged.cause);
    this.name = "TaskSavedWithoutAuditEntryError";
  }
}

/** Rethrows a failed entry with the Task as stored. appendWriteEntry throws nothing else. */
const keptWithoutEntry =
  (task: Task) =>
  (unlogged: AuditEntryNotWrittenError): never => {
    throw new TaskSavedWithoutAuditEntryError(task, unlogged);
  };

export type TaskService = {
  create: (
    input: CreateTaskInput & {
      tenantId: string;
      projectId: string;
      correlationId: string;
      actorName: string;
    },
  ) => Promise<Task>;
  listByProject: (tenantId: string, projectId: string) => Promise<Task[]>;
  get: (tenantId: string, taskId: string) => Promise<Task | null>;
  update: (
    input: UpdateTaskInput & {
      tenantId: string;
      taskId: string;
      correlationId: string;
      actorName: string;
    },
  ) => Promise<Task>;
};

export const createTaskService = (
  repository: TaskRepository,
  projects: Pick<ProjectService, "get">,
  actionLogs: AgentActionLogRepository,
): TaskService => ({
  create: async ({
    tenantId,
    projectId,
    correlationId,
    actorName,
    ...input
  }) => {
    const parsed = createTaskInputSchema.parse(input);
    const project = await projects.get(tenantId, projectId);

    if (!project) {
      throw new ProjectNotFoundError();
    }

    const created = await repository.create({
      tenantId,
      projectId,
      title: parsed.title,
      description: parsed.description ?? "",
      status: "todo",
      assignee: parsed.assignee ?? null,
    });

    await appendWriteEntry(
      actionLogs,
      { actorName, correlationId },
      {
        tenantId,
        toolName: "tasks.create",
        input: { projectId, ...parsed },
        output: created,
        projectId,
        taskId: created.id,
      },
    ).catch(keptWithoutEntry(created));

    return created;
  },
  listByProject: (tenantId, projectId) =>
    repository.listByTenantAndProject(tenantId, projectId),
  get: (tenantId, taskId) => repository.getByTenantAndId(tenantId, taskId),
  update: async ({
    tenantId,
    taskId,
    correlationId,
    actorName,
    ...input
  }) => {
    const parsed = updateTaskInputSchema.parse(input);
    const updated = await repository.updateByTenantAndId(
      tenantId,
      taskId,
      parsed,
    );

    if (!updated) {
      throw new TaskNotFoundError();
    }

    await appendWriteEntry(
      actionLogs,
      { actorName, correlationId },
      {
        tenantId,
        toolName: "tasks.update",
        input: { taskId, ...parsed },
        output: updated,
        projectId: updated.projectId,
        taskId: updated.id,
      },
    ).catch(keptWithoutEntry(updated));

    return updated;
  },
});
