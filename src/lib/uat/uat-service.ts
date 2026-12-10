import {
  ProjectNotFoundError,
  type ProjectService,
} from "@/lib/projects/project-service";
import {
  completeUatItemInputSchema,
  createUatChecklistInputSchema,
  type UatChecklist,
} from "./schemas";
import type { UatRepository } from "./uat-repository";

export class UatChecklistNotFoundError extends Error {
  constructor(message = "UAT checklist not found") {
    super(message);
    this.name = "UatChecklistNotFoundError";
  }
}

export class UatStateError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UatStateError";
  }
}

export type UatService = {
  createChecklist: (input: {
    tenantId: string;
    projectId: string;
    labels: string[];
  }) => Promise<UatChecklist>;
  getByProject: (
    tenantId: string,
    projectId: string,
  ) => Promise<UatChecklist | null>;
  completeItem: (input: {
    tenantId: string;
    projectId: string;
    itemId: string;
    actorId: string;
  }) => Promise<UatChecklist>;
  signOff: (input: {
    tenantId: string;
    projectId: string;
    actorId: string;
  }) => Promise<UatChecklist>;
};

export const createUatService = (deps: {
  checklists: UatRepository;
  projects: Pick<ProjectService, "get">;
}): UatService => ({
  createChecklist: async ({ tenantId, projectId, labels }) => {
    const parsed = createUatChecklistInputSchema.parse({ labels });
    const project = await deps.projects.get(tenantId, projectId);
    if (!project) {
      throw new ProjectNotFoundError();
    }

    const checklist = await deps.checklists.createOrReplaceUnsigned({
      tenantId,
      projectId,
      labels: parsed.labels,
    });
    if (!checklist) {
      throw new UatStateError("Checklist already signed off");
    }
    return checklist;
  },
  getByProject: (tenantId, projectId) =>
    deps.checklists.getByTenantAndProject(tenantId, projectId),
  completeItem: async ({ tenantId, projectId, itemId, actorId }) => {
    const parsed = completeUatItemInputSchema.parse({ itemId });
    const completed = await deps.checklists.completeItem(tenantId, projectId, {
      itemId: parsed.itemId,
      completedBy: actorId,
    });
    if (completed) {
      return completed;
    }

    // The compare-and-set matched nothing. Read the checklist to say why.
    const current = await deps.checklists.getByTenantAndProject(
      tenantId,
      projectId,
    );
    if (!current) {
      throw new UatChecklistNotFoundError();
    }
    if (current.signedOffAt) {
      throw new UatStateError("Checklist already signed off");
    }
    const item = current.items.find((entry) => entry.id === parsed.itemId);
    if (!item) {
      throw new UatChecklistNotFoundError("UAT item not found");
    }
    if (!item.completed) {
      throw new UatStateError("UAT item could not be completed");
    }
    // The item was already complete. The first completion stands.
    return current;
  },
  signOff: async ({ tenantId, projectId, actorId }) => {
    const signed = await deps.checklists.signOff(tenantId, projectId, {
      signedOffBy: actorId,
    });
    if (signed) {
      return signed;
    }

    const current = await deps.checklists.getByTenantAndProject(
      tenantId,
      projectId,
    );
    if (!current) {
      throw new UatChecklistNotFoundError();
    }
    if (current.signedOffAt) {
      throw new UatStateError("Already signed off");
    }
    throw new UatStateError("All UAT items must be completed first");
  },
});
