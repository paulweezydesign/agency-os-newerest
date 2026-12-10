import {
  ProjectNotFoundError,
  type ProjectService,
} from "@/lib/projects/project-service";
import type { ChangeRequestRepository } from "./change-request-repository";
import {
  createChangeRequestInputSchema,
  decideChangeRequestInputSchema,
  type ChangeRequest,
  type ChangeRequestStatus,
} from "./schemas";

export class ChangeRequestNotFoundError extends Error {
  constructor(message = "Change request not found") {
    super(message);
    this.name = "ChangeRequestNotFoundError";
  }
}

export class ChangeRequestStateError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ChangeRequestStateError";
  }
}

export type ChangeRequestService = {
  create: (input: {
    tenantId: string;
    projectId: string;
    title: string;
    scopeImpact: string;
    timelineImpact: string;
    budgetImpact: number;
    createdBy: string;
    createdByRole: "agency" | "client";
  }) => Promise<ChangeRequest>;
  listByProject: (
    tenantId: string,
    projectId: string,
  ) => Promise<ChangeRequest[]>;
  decide: (input: {
    tenantId: string;
    projectId: string;
    changeRequestId: string;
    decision: "approve" | "reject";
    actorId: string;
    actorRole: "agency" | "client";
  }) => Promise<ChangeRequest>;
};

type Decision = Pick<
  Parameters<ChangeRequestService["decide"]>[0],
  "decision" | "actorRole"
>;

// The statuses a decision may act on. The repository update expects the same
// statuses, so a decision that lost a race is refused there as well.
const actionableStatuses = ({
  decision,
  actorRole,
}: Decision): ChangeRequestStatus[] => {
  if (decision === "reject") {
    return ["draft", "pending_agency", "pending_client"];
  }
  return [actorRole === "agency" ? "pending_agency" : "pending_client"];
};

const assertActionable = (status: ChangeRequestStatus, decision: Decision) => {
  if (status === "approved" || status === "rejected") {
    throw new ChangeRequestStateError(`Already ${status}`);
  }
  if (!actionableStatuses(decision).includes(status)) {
    throw new ChangeRequestStateError(
      decision.actorRole === "agency"
        ? "Agency can only approve when pending_agency"
        : "Client can only approve when pending_client",
    );
  }
};

export const createChangeRequestService = (deps: {
  changeRequests: ChangeRequestRepository;
  projects: Pick<ProjectService, "get">;
}): ChangeRequestService => ({
  create: async ({
    tenantId,
    projectId,
    createdBy,
    createdByRole,
    ...input
  }) => {
    const parsed = createChangeRequestInputSchema.parse(input);
    const project = await deps.projects.get(tenantId, projectId);
    if (!project) {
      throw new ProjectNotFoundError();
    }

    return deps.changeRequests.create({
      tenantId,
      projectId,
      title: parsed.title,
      scopeImpact: parsed.scopeImpact,
      timelineImpact: parsed.timelineImpact,
      budgetImpact: parsed.budgetImpact,
      status: createdByRole === "agency" ? "pending_client" : "pending_agency",
      createdBy,
      createdByRole,
    });
  },
  listByProject: (tenantId, projectId) =>
    deps.changeRequests.listByProject(tenantId, projectId),
  decide: async ({
    tenantId,
    projectId,
    changeRequestId,
    decision,
    actorId,
    actorRole,
  }) => {
    decideChangeRequestInputSchema.parse({ decision });

    const assertDecidable = async () => {
      const existing = await deps.changeRequests.getByTenantAndId(
        tenantId,
        changeRequestId,
      );
      // Check the authorized URL project before any state validation or mutation.
      if (!existing || existing.projectId !== projectId) {
        throw new ChangeRequestNotFoundError();
      }
      assertActionable(existing.status, { decision, actorRole });
    };

    await assertDecidable();
    const updated = await deps.changeRequests.update(
      tenantId,
      changeRequestId,
      { projectId, status: actionableStatuses({ decision, actorRole }) },
      {
        status: decision === "approve" ? "approved" : "rejected",
        decidedAt: new Date().toISOString(),
        ...(actorRole === "agency"
          ? { agencyApprovedBy: actorId }
          : { clientApprovedBy: actorId }),
      },
    );
    if (updated) {
      return updated;
    }

    // The update matched nothing, so the request was decided or removed after
    // the check above. Report what is stored now, as a later caller would see it.
    await assertDecidable();
    throw new ChangeRequestStateError(
      "Change request changed during the decision; try again",
    );
  },
});
