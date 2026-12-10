import { describe, expect, it } from "vitest";
import { createInMemoryClientRepository } from "@/lib/clients/client-repository";
import { createClientService } from "@/lib/clients/client-service";
import { createInMemoryBudgetAlertRepository } from "@/lib/projects/budget-alert-repository";
import { createInMemoryProjectRepository } from "@/lib/projects/project-repository";
import { createProjectService } from "@/lib/projects/project-service";
import { createInMemoryChangeRequestRepository } from "./change-request-repository";
import {
  ChangeRequestNotFoundError,
  ChangeRequestStateError,
  createChangeRequestService,
} from "./change-request-service";

const setup = async () => {
  const clients = createClientService(createInMemoryClientRepository());
  const projects = createProjectService(
    createInMemoryProjectRepository(),
    clients,
    createInMemoryBudgetAlertRepository(),
  );
  const changeRequests = createChangeRequestService({
    changeRequests: createInMemoryChangeRequestRepository(),
    projects,
  });
  const client = await clients.create({ tenantId: "t1", name: "Acme" });
  const project = await projects.create({
    tenantId: "t1",
    clientId: client.id,
    name: "Site",
    budget: 1000,
    timelineStart: "2026-01-01",
    timelineEnd: "2026-02-01",
  });
  return { changeRequests, project };
};

const createFromAgency = async () => {
  const { changeRequests, project } = await setup();
  const created = await changeRequests.create({
    tenantId: "t1",
    projectId: project.id,
    title: "Add blog",
    scopeImpact: "New section",
    timelineImpact: "+1 week",
    budgetImpact: 1500,
    createdBy: "operator",
    createdByRole: "agency",
  });
  const decide = (
    actorRole: "agency" | "client",
    decision: "approve" | "reject",
  ) =>
    changeRequests.decide({
      tenantId: "t1",
      projectId: project.id,
      changeRequestId: created.id,
      decision,
      actorId: `user-${actorRole}`,
      actorRole,
    });
  return { changeRequests, project, created, decide };
};

describe("change request service", () => {
  it("creates agency CR pending client and approves via client", async () => {
    const { changeRequests, project } = await setup();

    const created = await changeRequests.create({
      tenantId: "t1",
      projectId: project.id,
      title: "Add blog",
      scopeImpact: "New section",
      timelineImpact: "+1 week",
      budgetImpact: 1500,
      createdBy: "operator",
      createdByRole: "agency",
    });

    expect(created.status).toBe("pending_client");

    const approved = await changeRequests.decide({
      tenantId: "t1",
      projectId: project.id,
      changeRequestId: created.id,
      decision: "approve",
      actorId: "user-client",
      actorRole: "client",
    });

    expect(approved.status).toBe("approved");
    expect(approved.clientApprovedBy).toBe("user-client");
  });

  it("refuses an agency approval while the Client has to decide", async () => {
    const { decide } = await createFromAgency();

    await expect(decide("agency", "approve")).rejects.toThrow(
      new ChangeRequestStateError("Agency can only approve when pending_agency"),
    );
  });

  it("refuses a second decision with the stored outcome", async () => {
    const { decide } = await createFromAgency();
    await decide("agency", "reject");

    await expect(decide("client", "approve")).rejects.toThrow(
      new ChangeRequestStateError("Already rejected"),
    );
  });

  it("lets only one of the agency and the Client decide at the same time", async () => {
    const { changeRequests, project, decide } = await createFromAgency();

    const results = await Promise.allSettled([
      decide("client", "approve"),
      decide("agency", "reject"),
    ]);

    const winners = results.flatMap((result) =>
      result.status === "fulfilled" ? [result.value] : [],
    );
    const losers = results.flatMap((result) =>
      result.status === "rejected" ? [result.reason] : [],
    );
    expect(winners).toHaveLength(1);
    expect(losers).toEqual([
      new ChangeRequestStateError(`Already ${winners[0].status}`),
    ]);
    expect(await changeRequests.listByProject("t1", project.id)).toEqual(
      winners,
    );
  });

  it("does not find a request through another Project", async () => {
    const { created, changeRequests } = await createFromAgency();

    await expect(
      changeRequests.decide({
        tenantId: "t1",
        projectId: "another-project",
        changeRequestId: created.id,
        decision: "reject",
        actorId: "user-agency",
        actorRole: "agency",
      }),
    ).rejects.toThrow(ChangeRequestNotFoundError);
  });
});
