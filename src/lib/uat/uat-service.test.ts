import { describe, expect, it } from "vitest";
import { ZodError } from "zod";
import { createInMemoryClientRepository } from "@/lib/clients/client-repository";
import { createClientService } from "@/lib/clients/client-service";
import { createInMemoryBudgetAlertRepository } from "@/lib/projects/budget-alert-repository";
import { createInMemoryProjectRepository } from "@/lib/projects/project-repository";
import {
  createProjectService,
  ProjectNotFoundError,
} from "@/lib/projects/project-service";
import { createInMemoryUatRepository } from "./uat-repository";
import {
  createUatService,
  UatChecklistNotFoundError,
  UatStateError,
} from "./uat-service";

const setup = async () => {
  const clients = createClientService(createInMemoryClientRepository());
  const projects = createProjectService(
    createInMemoryProjectRepository(),
    clients,
    createInMemoryBudgetAlertRepository(),
  );
  const uat = createUatService({
    checklists: createInMemoryUatRepository(),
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
  const scope = { tenantId: "t1", projectId: project.id };
  return { uat, scope };
};

describe("uat service", () => {
  it("completes checklist items and signs off without e-sign vendors", async () => {
    const { uat, scope } = await setup();

    const checklist = await uat.createChecklist({
      ...scope,
      labels: ["Login works", "Billing page loads"],
    });

    await expect(
      uat.signOff({ ...scope, actorId: "user-client" }),
    ).rejects.toBeInstanceOf(UatStateError);

    for (const item of checklist.items) {
      await uat.completeItem({
        ...scope,
        itemId: item.id,
        actorId: "user-client",
      });
    }

    const signed = await uat.signOff({ ...scope, actorId: "user-client" });

    expect(signed.signedOffAt).toBeTruthy();
    expect(signed.signedOffBy).toBe("user-client");
    expect(await uat.getByProject(scope.tenantId, scope.projectId)).toEqual(
      signed,
    );
  });

  it("rejects empty labels and unknown Projects", async () => {
    const { uat, scope } = await setup();

    await expect(
      uat.createChecklist({ ...scope, labels: [] }),
    ).rejects.toBeInstanceOf(ZodError);
    await expect(
      uat.createChecklist({ ...scope, labels: ["  "] }),
    ).rejects.toBeInstanceOf(ZodError);
    await expect(
      uat.createChecklist({
        tenantId: "t2",
        projectId: scope.projectId,
        labels: ["Login works"],
      }),
    ).rejects.toBeInstanceOf(ProjectNotFoundError);
    expect(await uat.getByProject(scope.tenantId, scope.projectId)).toBeNull();
  });

  it("replaces an unsigned checklist but never a signed-off one", async () => {
    const { uat, scope } = await setup();
    await uat.createChecklist({ ...scope, labels: ["Login works"] });

    const replaced = await uat.createChecklist({
      ...scope,
      labels: ["Checkout works"],
    });
    expect(replaced.items.map((item) => item.label)).toEqual([
      "Checkout works",
    ]);

    await uat.completeItem({
      ...scope,
      itemId: replaced.items[0].id,
      actorId: "user-client",
    });
    const signed = await uat.signOff({ ...scope, actorId: "user-client" });

    await expect(
      uat.createChecklist({ ...scope, labels: ["Something else"] }),
    ).rejects.toBeInstanceOf(UatStateError);
    expect(await uat.getByProject(scope.tenantId, scope.projectId)).toEqual(
      signed,
    );
  });

  it("reports a missing checklist or item as not found", async () => {
    const { uat, scope } = await setup();

    await expect(
      uat.completeItem({ ...scope, itemId: "item-1", actorId: "user-client" }),
    ).rejects.toBeInstanceOf(UatChecklistNotFoundError);
    await expect(
      uat.signOff({ ...scope, actorId: "user-client" }),
    ).rejects.toBeInstanceOf(UatChecklistNotFoundError);

    await uat.createChecklist({ ...scope, labels: ["Login works"] });
    await expect(
      uat.completeItem({ ...scope, itemId: "item-1", actorId: "user-client" }),
    ).rejects.toThrow(new UatChecklistNotFoundError("UAT item not found"));
    await expect(
      uat.completeItem({ ...scope, itemId: "", actorId: "user-client" }),
    ).rejects.toBeInstanceOf(ZodError);
  });

  it("keeps the first completion of an item", async () => {
    const { uat, scope } = await setup();
    const checklist = await uat.createChecklist({
      ...scope,
      labels: ["Login works"],
    });
    const itemId = checklist.items[0].id;

    const first = await uat.completeItem({
      ...scope,
      itemId,
      actorId: "user-client",
    });
    const again = await uat.completeItem({
      ...scope,
      itemId,
      actorId: "user-other",
    });

    expect(again).toEqual(first);
    expect(again.items[0].completedBy).toBe("user-client");
  });

  it("refuses changes after sign-off", async () => {
    const { uat, scope } = await setup();
    const checklist = await uat.createChecklist({
      ...scope,
      labels: ["Login works"],
    });
    const itemId = checklist.items[0].id;
    await uat.completeItem({ ...scope, itemId, actorId: "user-client" });
    await uat.signOff({ ...scope, actorId: "user-client" });

    await expect(
      uat.signOff({ ...scope, actorId: "user-other" }),
    ).rejects.toThrow(new UatStateError("Already signed off"));
    await expect(
      uat.completeItem({ ...scope, itemId, actorId: "user-other" }),
    ).rejects.toThrow(new UatStateError("Checklist already signed off"));
  });

  it("lets only one of two concurrent sign-offs succeed", async () => {
    const { uat, scope } = await setup();
    const checklist = await uat.createChecklist({
      ...scope,
      labels: ["Login works"],
    });
    await uat.completeItem({
      ...scope,
      itemId: checklist.items[0].id,
      actorId: "user-client",
    });

    const results = await Promise.allSettled(
      ["user-a", "user-b"].map((actorId) => uat.signOff({ ...scope, actorId })),
    );

    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const rejected = results.flatMap((r) =>
      r.status === "rejected" ? [r.reason] : [],
    );
    expect(rejected).toHaveLength(1);
    expect(rejected[0]).toBeInstanceOf(UatStateError);
  });
});
