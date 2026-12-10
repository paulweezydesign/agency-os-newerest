import { randomUUID } from "node:crypto";
import type { ChangeRequest, ChangeRequestStatus } from "./schemas";

export type ChangeRequestRepository = {
  create: (
    input: Omit<ChangeRequest, "id" | "createdAt" | "decidedAt">,
  ) => Promise<ChangeRequest>;
  // Oldest first.
  listByProject: (
    tenantId: string,
    projectId: string,
  ) => Promise<ChangeRequest[]>;
  getByTenantAndId: (
    tenantId: string,
    id: string,
  ) => Promise<ChangeRequest | null>;
  // Compare-and-set in one step: the patch is applied only while the record is
  // still in the expected Project and in one of the expected statuses. Otherwise
  // nothing changes and the result is null, so two decisions cannot both win.
  // A field the patch leaves undefined keeps its stored value.
  update: (
    tenantId: string,
    id: string,
    expected: { projectId: string; status: readonly ChangeRequestStatus[] },
    patch: Partial<
      Pick<
        ChangeRequest,
        | "status"
        | "agencyApprovedBy"
        | "clientApprovedBy"
        | "decidedAt"
      >
    >,
  ) => Promise<ChangeRequest | null>;
};

export const createInMemoryChangeRequestRepository =
  (): ChangeRequestRepository => {
    const items: ChangeRequest[] = [];

    // Callers get copies, as they do from the database: a record handed out
    // earlier never changes under them.
    return {
      create: async (input) => {
        const entry: ChangeRequest = {
          id: randomUUID(),
          ...input,
          createdAt: new Date().toISOString(),
        };
        items.push(entry);
        return structuredClone(entry);
      },
      listByProject: async (tenantId, projectId) =>
        structuredClone(
          items.filter(
            (item) =>
              item.tenantId === tenantId && item.projectId === projectId,
          ),
        ),
      getByTenantAndId: async (tenantId, id) =>
        structuredClone(
          items.find((item) => item.tenantId === tenantId && item.id === id) ??
            null,
        ),
      update: async (tenantId, id, expected, patch) => {
        const item = items.find(
          (entry) =>
            entry.tenantId === tenantId &&
            entry.id === id &&
            entry.projectId === expected.projectId &&
            expected.status.includes(entry.status),
        );
        if (!item) {
          return null;
        }
        Object.assign(
          item,
          Object.fromEntries(
            Object.entries(patch).filter(([, value]) => value !== undefined),
          ),
        );
        return structuredClone(item);
      },
    };
  };

export type { ChangeRequestStatus };
