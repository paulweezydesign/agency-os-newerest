import type { AgentActionLogRepository } from "@/lib/agent-action-logs/agent-action-log-repository";
import {
  appendWriteEntry,
  type WriteActor,
} from "@/lib/agent-action-logs/write-entry";
import type { ClientService } from "@/lib/clients/client-service";
import type { SlackNotifier } from "@/lib/slack/notify";
import type { BudgetAlertRepository } from "./budget-alert-repository";
import { evaluateBudgetGuardrails } from "./budget-guardrails";
import type { ProjectRepository } from "./project-repository";
import {
  bindGithubRepoInputSchema,
  createProjectInputSchema,
  recordProjectSpendInputSchema,
  type BindGithubRepoInput,
  type BudgetAlert,
  type CreateProjectInput,
  type Project,
  type RecordProjectSpendInput,
} from "./schemas";

export class ClientNotFoundError extends Error {
  constructor(message = "Client not found for tenant") {
    super(message);
    this.name = "ClientNotFoundError";
  }
}

export class ProjectNotFoundError extends Error {
  constructor(message = "Project not found for tenant") {
    super(message);
    this.name = "ProjectNotFoundError";
  }
}

export type RecordSpendResult = {
  project: Project;
  alerts: BudgetAlert[];
};

/**
 * A write given an actor appends its projects.* entry. If that entry cannot be
 * written the write is taken back and AuditEntryNotWrittenError thrown.
 */
export type ProjectService = {
  create: (
    input: CreateProjectInput & { tenantId: string; clientId: string } &
      WriteActor,
  ) => Promise<Project>;
  listByClient: (tenantId: string, clientId: string) => Promise<Project[]>;
  get: (tenantId: string, id: string) => Promise<Project | null>;
  recordSpend: (
    input: RecordProjectSpendInput & { tenantId: string; projectId: string } &
      WriteActor,
  ) => Promise<RecordSpendResult>;
  listBudgetAlerts: (
    tenantId: string,
    projectId: string,
  ) => Promise<BudgetAlert[]>;
  bindGithubRepo: (
    input: BindGithubRepoInput & { tenantId: string; projectId: string } &
      WriteActor,
  ) => Promise<Project>;
};

export const createProjectService = (
  repository: ProjectRepository,
  clients: Pick<ClientService, "get">,
  budgetAlerts: BudgetAlertRepository,
  notifier?: Pick<SlackNotifier, "notifyBudgetAlert">,
  actionLogs?: AgentActionLogRepository,
): ProjectService => ({
  create: async ({ tenantId, clientId, actorName, correlationId, ...input }) => {
    const parsed = createProjectInputSchema.parse(input);
    const client = await clients.get(tenantId, clientId);

    if (!client) {
      throw new ClientNotFoundError();
    }

    const created = await repository.create({
      tenantId,
      clientId,
      name: parsed.name,
      budget: parsed.budget,
      timelineStart: parsed.timelineStart,
      timelineEnd: parsed.timelineEnd,
    });

    await appendWriteEntry(
      actionLogs,
      { actorName, correlationId },
      {
        tenantId,
        toolName: "projects.create",
        input: { clientId, ...parsed },
        output: created,
        projectId: created.id,
        clientId,
      },
      () => repository.deleteByTenantAndId(tenantId, created.id),
    );

    return created;
  },
  listByClient: (tenantId, clientId) =>
    repository.listByTenantAndClient(tenantId, clientId),
  get: (tenantId, id) => repository.getByTenantAndId(tenantId, id),
  recordSpend: async ({
    tenantId,
    projectId,
    actorName,
    correlationId,
    ...input
  }) => {
    const parsed = recordProjectSpendInputSchema.parse(input);
    const project = await repository.getByTenantAndId(tenantId, projectId);

    if (!project) {
      throw new ProjectNotFoundError();
    }

    const previousSpend = project.spend;
    const updated = await repository.updateSpendByTenantAndId(
      tenantId,
      projectId,
      previousSpend + parsed.amount,
    );

    if (!updated) {
      throw new ProjectNotFoundError();
    }

    // Before the Budget alerts, so an undone spend raises none.
    await appendWriteEntry(
      actionLogs,
      { actorName, correlationId },
      {
        tenantId,
        toolName: "projects.recordSpend",
        input: { projectId, ...parsed },
        output: updated,
        projectId,
        clientId: updated.clientId,
      },
      () => repository.updateSpendByTenantAndId(tenantId, projectId, previousSpend),
    );

    const crossed = evaluateBudgetGuardrails({
      budget: updated.budget,
      spend: updated.spend,
    });

    const createdAlerts = (
      await Promise.all(
        crossed.map((threshold) =>
          budgetAlerts.createIfAbsent({
            tenantId,
            projectId,
            threshold,
            spend: updated.spend,
            budget: updated.budget,
          }),
        ),
      )
    )
      .filter((alert): alert is BudgetAlert => alert !== null)
      .sort((a, b) => a.threshold - b.threshold);

    await Promise.all(
      createdAlerts.map((alert) =>
        notifier?.notifyBudgetAlert({
          tenantId,
          alert,
          correlationId: `budget-${alert.id}`,
        }),
      ),
    );

    return {
      project: updated,
      alerts: createdAlerts,
    };
  },
  listBudgetAlerts: (tenantId, projectId) =>
    budgetAlerts.listByTenantAndProject(tenantId, projectId),
  bindGithubRepo: async ({
    tenantId,
    projectId,
    actorName,
    correlationId,
    ...input
  }) => {
    const parsed = bindGithubRepoInputSchema.parse(input);
    const project = await repository.getByTenantAndId(tenantId, projectId);

    if (!project) {
      throw new ProjectNotFoundError();
    }

    const previousRepo = project.githubRepo ?? null;
    const updated = await repository.updateGithubRepoByTenantAndId(
      tenantId,
      projectId,
      parsed.githubRepo,
    );

    if (!updated) {
      throw new ProjectNotFoundError();
    }

    await appendWriteEntry(
      actionLogs,
      { actorName, correlationId },
      {
        tenantId,
        toolName: "projects.bindGithubRepo",
        input: { projectId, ...parsed },
        output: updated,
        projectId,
        clientId: updated.clientId,
      },
      () =>
        repository.updateGithubRepoByTenantAndId(tenantId, projectId, previousRepo),
    );

    return updated;
  },
});
