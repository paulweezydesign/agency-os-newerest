import { describe, expect, it } from "vitest";
import { createInMemoryAgentActionLogRepository } from "@/lib/agent-action-logs/agent-action-log-repository";
import { createInMemoryClientRepository } from "@/lib/clients/client-repository";
import { createClientService } from "@/lib/clients/client-service";
import { createInMemoryBudgetAlertRepository } from "@/lib/projects/budget-alert-repository";
import { createInMemoryProjectRepository } from "@/lib/projects/project-repository";
import { createProjectService } from "@/lib/projects/project-service";
import { createInMemoryTaskRepository } from "@/lib/tasks/task-repository";
import { createTaskService } from "@/lib/tasks/task-service";
import { LinearClientError, type LinearClient } from "./linear-client";
import { syncTaskToLinear } from "./push-task-to-linear";
import { createInMemorySyncLogRepository } from "./sync-log-repository";
import { createUuidLinearClient } from "./testing/uuid-linear-client";
import { withLinearTaskSync } from "./with-linear-task-sync";

const setup = async (linear: LinearClient) => {
  const clients = createClientService(createInMemoryClientRepository());
  const projects = createProjectService(
    createInMemoryProjectRepository(),
    clients,
    createInMemoryBudgetAlertRepository(),
  );
  const taskRepo = createInMemoryTaskRepository();
  const syncLogs = createInMemorySyncLogRepository();
  const base = createTaskService(
    taskRepo,
    projects,
    createInMemoryAgentActionLogRepository(),
  );
  const tasks = withLinearTaskSync(
    base,
    syncTaskToLinear({ tasks: taskRepo, syncLogs, getLinear: () => linear }),
  );

  const client = await clients.create({ tenantId: "tenant-a", name: "Acme" });
  const project = await projects.create({
    tenantId: "tenant-a",
    clientId: client.id,
    name: "Site",
    budget: 1000,
    timelineStart: "2026-09-01",
    timelineEnd: "2026-10-01",
  });

  return { tasks, taskRepo, syncLogs, projectId: project.id };
};

describe("withLinearTaskSync", () => {
  it("pushes create and status/assignee updates to Linear", async () => {
    const linear = createUuidLinearClient();
    const { tasks, projectId } = await setup(linear.client);

    const created = await tasks.create({
      tenantId: "tenant-a",
      projectId,
      title: "Task A",
      assignee: "alice@agency.test",
      correlationId: "c1",
      actorName: "agent-operator",
    });

    const [issueId] = [...linear.issues.keys()];
    expect(created.linearIssueId).toBe(issueId);
    expect(linear.issues.get(issueId!)).toMatchObject({
      status: "unstarted",
      assignee: "alice@agency.test",
    });

    const updated = await tasks.update({
      tenantId: "tenant-a",
      taskId: created.id,
      status: "done",
      assignee: "bob@agency.test",
      correlationId: "c2",
      actorName: "agent-operator",
    });

    expect(updated.linearIssueId).toBe(issueId);
    expect(linear.issues.size).toBe(1);
    expect(linear.issues.get(issueId!)).toMatchObject({
      status: "completed",
      assignee: "bob@agency.test",
    });
  });

  it("saves the Task when Linear fails and leaves an error in the sync log", async () => {
    const refusal = new LinearClientError("Linear refused issueCreate: test refusal");
    const linear: LinearClient = {
      createIssue: async () => {
        throw refusal;
      },
      updateIssue: async () => {
        throw refusal;
      },
    };
    const { tasks, taskRepo, syncLogs, projectId } = await setup(linear);

    const created = await tasks.create({
      tenantId: "tenant-a",
      projectId,
      title: "Task A",
      correlationId: "c1",
      actorName: "agent-operator",
    });
    const updated = await tasks.update({
      tenantId: "tenant-a",
      taskId: created.id,
      status: "in_progress",
      correlationId: "c2",
      actorName: "agent-operator",
    });

    expect(created).toMatchObject({ title: "Task A", linearIssueId: null });
    expect(updated).toMatchObject({ status: "in_progress", linearIssueId: null });
    expect(await taskRepo.getByTenantAndId("tenant-a", created.id)).toEqual(updated);
    expect(await syncLogs.listByTenant("tenant-a")).toEqual([
      expect.objectContaining({
        taskId: created.id,
        direction: "outbound",
        outcome: "error",
        message: "Could not create the Linear issue: Linear refused issueCreate: test refusal",
        details: expect.objectContaining({ outcome: "not_performed" }),
      }),
      expect.objectContaining({ taskId: created.id, outcome: "error" }),
    ]);
  });
});
