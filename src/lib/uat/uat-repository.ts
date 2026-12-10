import { randomUUID } from "node:crypto";
import type { UatChecklist } from "./schemas";

export type UatChecklistCreateRecord = {
  tenantId: string;
  projectId: string;
  labels: string[];
};

// One checklist per Tenant and Project. Every write is one compare-and-set and
// resolves to null when the stored checklist is not in the state it requires.
export type UatRepository = {
  // Null when the checklist is signed off: the sign-off is the Client's
  // acceptance record and is never replaced.
  createOrReplaceUnsigned: (
    input: UatChecklistCreateRecord,
  ) => Promise<UatChecklist | null>;
  getByTenantAndProject: (
    tenantId: string,
    projectId: string,
  ) => Promise<UatChecklist | null>;
  // Null unless the checklist is unsigned and holds this item, not yet complete.
  completeItem: (
    tenantId: string,
    projectId: string,
    completion: { itemId: string; completedBy: string },
  ) => Promise<UatChecklist | null>;
  // Null unless the checklist is unsigned and every item is complete.
  signOff: (
    tenantId: string,
    projectId: string,
    signOff: { signedOffBy: string },
  ) => Promise<UatChecklist | null>;
};

export const createInMemoryUatRepository = (): UatRepository => {
  const checklists: UatChecklist[] = [];
  const find = (tenantId: string, projectId: string) =>
    checklists.find(
      (entry) => entry.tenantId === tenantId && entry.projectId === projectId,
    );

  return {
    createOrReplaceUnsigned: async ({ tenantId, projectId, labels }) => {
      const items = labels.map((label) => ({
        id: randomUUID(),
        label,
        completed: false,
      }));
      const existing = find(tenantId, projectId);
      if (existing?.signedOffAt) {
        return null;
      }
      if (existing) {
        // The stored record is replaced in place, so its id and createdAt stay.
        existing.items = items;
        return structuredClone(existing);
      }

      const checklist: UatChecklist = {
        id: randomUUID(),
        tenantId,
        projectId,
        items,
        createdAt: new Date().toISOString(),
      };
      checklists.push(checklist);
      return structuredClone(checklist);
    },
    getByTenantAndProject: async (tenantId, projectId) =>
      structuredClone(find(tenantId, projectId) ?? null),
    completeItem: async (tenantId, projectId, { itemId, completedBy }) => {
      const checklist = find(tenantId, projectId);
      const item = checklist?.items.find((entry) => entry.id === itemId);
      if (!checklist || checklist.signedOffAt || !item || item.completed) {
        return null;
      }

      item.completed = true;
      item.completedBy = completedBy;
      item.completedAt = new Date().toISOString();
      return structuredClone(checklist);
    },
    signOff: async (tenantId, projectId, { signedOffBy }) => {
      const checklist = find(tenantId, projectId);
      if (
        !checklist ||
        checklist.signedOffAt ||
        !checklist.items.every((item) => item.completed)
      ) {
        return null;
      }

      checklist.signedOffAt = new Date().toISOString();
      checklist.signedOffBy = signedOffBy;
      return structuredClone(checklist);
    },
  };
};
