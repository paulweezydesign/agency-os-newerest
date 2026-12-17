import { randomUUID } from "node:crypto";
import {
  creditDepositInputSchema,
  type CreditDepositInput,
  type Project,
} from "./schemas";

export type ProjectCreateRecord = {
  tenantId: string;
  clientId: string;
  name: string;
  budget: number;
  timelineStart: string;
  timelineEnd: string;
};

export type ProjectRepository = {
  create: (input: ProjectCreateRecord) => Promise<Project>;
  listByTenantAndClient: (
    tenantId: string,
    clientId: string,
  ) => Promise<Project[]>;
  getByTenantAndId: (
    tenantId: string,
    id: string,
  ) => Promise<Project | null>;
  /**
   * Adds `amount` (negative to take it back) to the spend in one atomic update
   * and returns the Project after the change. Null when the Project is not in
   * the Tenant.
   */
  addSpendByTenantAndId: (
    tenantId: string,
    id: string,
    amount: number,
  ) => Promise<Project | null>;
  updateGithubRepoByTenantAndId: (
    tenantId: string,
    id: string,
    githubRepo: string | null,
  ) => Promise<Project | null>;
  /** Only takes back a create whose audit entry could not be written. */
  deleteByTenantAndId: (tenantId: string, id: string) => Promise<boolean>;
  /**
   * Adds a paid Checkout Session's amount to the Deposit total in one atomic
   * update, at most once per session. `credited` is false when the session was
   * already credited. Null when the Project is not in the Tenant.
   */
  creditDepositByTenantAndId: (
    tenantId: string,
    id: string,
    deposit: CreditDepositInput,
  ) => Promise<{ project: Project; credited: boolean } | null>;
};

export const createInMemoryProjectRepository = (): ProjectRepository => {
  const projects: Project[] = [];
  const creditedSessionIds = new Map<string, Set<string>>();

  return {
    create: async (input) => {
      const project: Project = {
        id: randomUUID(),
        ...input,
        spend: 0,
        depositTotal: 0,
        githubRepo: null,
        createdAt: new Date().toISOString(),
      };
      projects.push(project);
      return project;
    },
    listByTenantAndClient: async (tenantId, clientId) =>
      projects.filter(
        (project) =>
          project.tenantId === tenantId && project.clientId === clientId,
      ),
    getByTenantAndId: async (tenantId, id) =>
      projects.find(
        (project) => project.tenantId === tenantId && project.id === id,
      ) ?? null,
    addSpendByTenantAndId: async (tenantId, id, amount) => {
      const project = projects.find(
        (entry) => entry.tenantId === tenantId && entry.id === id,
      );

      if (!project) {
        return null;
      }

      project.spend += amount;
      // A copy, as MongoDB returns, so the audit entry keeps this change's total.
      return { ...project };
    },
    updateGithubRepoByTenantAndId: async (tenantId, id, githubRepo) => {
      const project = projects.find(
        (entry) => entry.tenantId === tenantId && entry.id === id,
      );

      if (!project) {
        return null;
      }

      project.githubRepo = githubRepo;
      return project;
    },
    creditDepositByTenantAndId: async (tenantId, id, deposit) => {
      const { sessionId, amount } = creditDepositInputSchema.parse(deposit);
      const project = projects.find(
        (entry) => entry.tenantId === tenantId && entry.id === id,
      );

      if (!project) {
        return null;
      }

      const credited = creditedSessionIds.get(project.id) ?? new Set<string>();
      if (credited.has(sessionId)) {
        return { project, credited: false };
      }
      credited.add(sessionId);
      creditedSessionIds.set(project.id, credited);
      project.depositTotal += amount;
      return { project, credited: true };
    },
    deleteByTenantAndId: async (tenantId, id) => {
      const index = projects.findIndex(
        (project) => project.tenantId === tenantId && project.id === id,
      );
      if (index === -1) {
        return false;
      }

      projects.splice(index, 1);
      creditedSessionIds.delete(id);
      return true;
    },
  };
};
