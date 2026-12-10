import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { uatChecklistSchema, type UatChecklist } from "../schemas";
import type { UatRepository } from "../uat-repository";

/**
 * Test-only. The behaviour every UatRepository must have, registered as vitest
 * cases so the in-memory double and the Mongoose repository are held to the
 * same contract. Call it inside a describe block. Runtime code must never
 * import this file.
 */

export type UatRepositoryContractOptions = {
  createRepository: () => UatRepository;
  /**
   * Every checklist is written under one of these two Tenants, so a run
   * against a real database can remove what it created.
   */
  tenantId: string;
  otherTenantId: string;
};

const isoTimestamp = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

export const registerUatRepositoryContract = ({
  createRepository,
  tenantId,
  otherTenantId,
}: UatRepositoryContractOptions) => {
  // Each case works on its own Project, so cases never see each other's
  // checklists when the repository is backed by a shared database.
  const create = async (
    repository: UatRepository,
    labels = ["Login works", "Billing page loads"],
  ): Promise<UatChecklist> => {
    const checklist = await repository.createOrReplaceUnsigned({
      tenantId,
      projectId: randomUUID(),
      labels,
    });
    if (!checklist) {
      throw new Error("Expected a new checklist");
    }
    return checklist;
  };

  const completeAll = async (
    repository: UatRepository,
    checklist: UatChecklist,
  ) => {
    for (const item of checklist.items) {
      await repository.completeItem(tenantId, checklist.projectId, {
        itemId: item.id,
        completedBy: "user-client",
      });
    }
  };

  const createSigned = async (
    repository: UatRepository,
  ): Promise<UatChecklist> => {
    const checklist = await create(repository);
    await completeAll(repository, checklist);
    const signed = await repository.signOff(tenantId, checklist.projectId, {
      signedOffBy: "user-client",
    });
    if (!signed) {
      throw new Error("Expected a signed-off checklist");
    }
    return signed;
  };

  it("creates a checklist of incomplete items in label order", async () => {
    const repository = createRepository();
    const projectId = randomUUID();
    const labels = ["Login works", "Billing page loads", "Login works"];

    const created = await repository.createOrReplaceUnsigned({
      tenantId,
      projectId,
      labels,
    });

    // Parsing rejects a null where the port says optional, and the comparison
    // rejects any field the port does not have.
    expect(uatChecklistSchema.parse(created)).toEqual(created);
    expect(created).toMatchObject({ tenantId, projectId });
    expect(created?.createdAt).toMatch(isoTimestamp);
    expect(created?.signedOffAt).toBeUndefined();
    expect(created?.signedOffBy).toBeUndefined();
    expect(created?.items.map((item) => item.label)).toEqual(labels);
    expect(new Set(created?.items.map((item) => item.id)).size).toBe(3);
    for (const item of created?.items ?? []) {
      expect(item.completed).toBe(false);
      expect(item.completedBy).toBeUndefined();
      expect(item.completedAt).toBeUndefined();
    }
    expect(await repository.getByTenantAndProject(tenantId, projectId)).toEqual(
      created,
    );
  });

  it("returns null for a Project without a checklist", async () => {
    const repository = createRepository();
    const projectId = randomUUID();

    expect(
      await repository.getByTenantAndProject(tenantId, projectId),
    ).toBeNull();
    expect(
      await repository.completeItem(tenantId, projectId, {
        itemId: "507f1f77bcf86cd799439011",
        completedBy: "user-client",
      }),
    ).toBeNull();
    expect(
      await repository.signOff(tenantId, projectId, {
        signedOffBy: "user-client",
      }),
    ).toBeNull();
    expect(
      await repository.getByTenantAndProject(tenantId, projectId),
    ).toBeNull();
  });

  it("replaces an unsigned checklist in place", async () => {
    const repository = createRepository();
    const first = await create(repository);
    const { projectId } = first;
    await repository.completeItem(tenantId, projectId, {
      itemId: first.items[0].id,
      completedBy: "user-client",
    });

    const replaced = await repository.createOrReplaceUnsigned({
      tenantId,
      projectId,
      labels: ["Checkout works"],
    });

    expect(uatChecklistSchema.parse(replaced)).toEqual(replaced);
    expect(replaced).toMatchObject({
      id: first.id,
      createdAt: first.createdAt,
    });
    expect(replaced?.items).toHaveLength(1);
    expect(replaced?.items[0]).toMatchObject({
      label: "Checkout works",
      completed: false,
    });
    expect(replaced?.items[0].completedBy).toBeUndefined();
    expect(replaced?.items[0].completedAt).toBeUndefined();
    expect(first.items.map((item) => item.id)).not.toContain(
      replaced?.items[0].id,
    );
    expect(await repository.getByTenantAndProject(tenantId, projectId)).toEqual(
      replaced,
    );
    expect(
      await repository.completeItem(tenantId, projectId, {
        itemId: first.items[1].id,
        completedBy: "user-client",
      }),
    ).toBeNull();
  });

  it("completes an item once and keeps the first completion", async () => {
    const repository = createRepository();
    const checklist = await create(repository);
    const { projectId } = checklist;
    const [untouched, target] = checklist.items;

    const completed = await repository.completeItem(tenantId, projectId, {
      itemId: target.id,
      completedBy: "user-client",
    });

    expect(uatChecklistSchema.parse(completed)).toEqual(completed);
    expect(completed).toMatchObject({
      id: checklist.id,
      createdAt: checklist.createdAt,
    });
    expect(completed?.items).toHaveLength(2);
    expect(completed?.items[0]).toEqual(untouched);
    expect(completed?.items[1]).toMatchObject({
      id: target.id,
      label: target.label,
      completed: true,
      completedBy: "user-client",
    });
    expect(completed?.items[1].completedAt).toMatch(isoTimestamp);
    expect(completed?.signedOffAt).toBeUndefined();

    expect(
      await repository.completeItem(tenantId, projectId, {
        itemId: target.id,
        completedBy: "user-other",
      }),
    ).toBeNull();
    expect(await repository.getByTenantAndProject(tenantId, projectId)).toEqual(
      completed,
    );
  });

  it("returns null for an item the checklist does not hold", async () => {
    const repository = createRepository();
    const checklist = await create(repository);
    const elsewhere = await create(repository);

    for (const itemId of [
      "not-an-item-id",
      "507f1f77bcf86cd799439011",
      elsewhere.items[0].id,
    ]) {
      expect(
        await repository.completeItem(tenantId, checklist.projectId, {
          itemId,
          completedBy: "user-client",
        }),
      ).toBeNull();
    }

    expect(
      await repository.getByTenantAndProject(tenantId, checklist.projectId),
    ).toEqual(checklist);
    expect(
      await repository.getByTenantAndProject(tenantId, elsewhere.projectId),
    ).toEqual(elsewhere);
  });

  it("signs off once, and only when every item is complete", async () => {
    const repository = createRepository();
    const checklist = await create(repository);
    const { projectId } = checklist;
    await repository.completeItem(tenantId, projectId, {
      itemId: checklist.items[0].id,
      completedBy: "user-client",
    });

    expect(
      await repository.signOff(tenantId, projectId, {
        signedOffBy: "user-client",
      }),
    ).toBeNull();
    const incomplete = await repository.getByTenantAndProject(
      tenantId,
      projectId,
    );
    expect(incomplete?.signedOffAt).toBeUndefined();
    expect(incomplete?.signedOffBy).toBeUndefined();

    await repository.completeItem(tenantId, projectId, {
      itemId: checklist.items[1].id,
      completedBy: "user-client",
    });
    const signed = await repository.signOff(tenantId, projectId, {
      signedOffBy: "user-client",
    });

    expect(uatChecklistSchema.parse(signed)).toEqual(signed);
    expect(signed).toMatchObject({
      id: checklist.id,
      signedOffBy: "user-client",
    });
    expect(signed?.signedOffAt).toMatch(isoTimestamp);
    expect(signed?.items.map((item) => item.completed)).toEqual([true, true]);

    expect(
      await repository.signOff(tenantId, projectId, {
        signedOffBy: "user-other",
      }),
    ).toBeNull();
    expect(await repository.getByTenantAndProject(tenantId, projectId)).toEqual(
      signed,
    );
  });

  it("keeps a signed-off checklist when asked to replace it", async () => {
    const repository = createRepository();
    const signed = await createSigned(repository);

    expect(
      await repository.createOrReplaceUnsigned({
        tenantId,
        projectId: signed.projectId,
        labels: ["Checkout works"],
      }),
    ).toBeNull();
    expect(
      await repository.getByTenantAndProject(tenantId, signed.projectId),
    ).toEqual(signed);
  });

  it("keeps Tenants apart", async () => {
    const repository = createRepository();
    const checklist = await create(repository);
    const { projectId } = checklist;

    expect(
      await repository.getByTenantAndProject(otherTenantId, projectId),
    ).toBeNull();
    expect(
      await repository.completeItem(otherTenantId, projectId, {
        itemId: checklist.items[0].id,
        completedBy: "user-other",
      }),
    ).toBeNull();
    expect(await repository.getByTenantAndProject(tenantId, projectId)).toEqual(
      checklist,
    );

    await completeAll(repository, checklist);
    const completed = await repository.getByTenantAndProject(
      tenantId,
      projectId,
    );
    expect(
      await repository.signOff(otherTenantId, projectId, {
        signedOffBy: "user-other",
      }),
    ).toBeNull();

    const theirs = await repository.createOrReplaceUnsigned({
      tenantId: otherTenantId,
      projectId,
      labels: ["Checkout works"],
    });
    expect(theirs).toMatchObject({ tenantId: otherTenantId, projectId });
    expect(theirs?.id).not.toBe(checklist.id);
    expect(
      await repository.getByTenantAndProject(otherTenantId, projectId),
    ).toEqual(theirs);
    expect(await repository.getByTenantAndProject(tenantId, projectId)).toEqual(
      completed,
    );
  });

  it("hands out copies of the stored checklist", async () => {
    const repository = createRepository();
    const created = await create(repository);
    const { projectId } = created;
    const tamper = (checklist: UatChecklist | null) => {
      checklist?.items.pop();
      if (checklist) {
        checklist.signedOffAt = new Date().toISOString();
      }
    };

    tamper(created);
    tamper(await repository.getByTenantAndProject(tenantId, projectId));
    const completed = await repository.completeItem(tenantId, projectId, {
      itemId: created.items[0].id,
      completedBy: "user-client",
    });
    const stored = structuredClone(completed);
    tamper(completed);

    expect(await repository.getByTenantAndProject(tenantId, projectId)).toEqual(
      stored,
    );
    expect(stored?.items).toHaveLength(2);
    expect(stored?.signedOffAt).toBeUndefined();
  });

  it("lets only one of two concurrent completions of an item win", async () => {
    const repository = createRepository();
    const checklist = await create(repository);
    const { projectId } = checklist;

    const results = await Promise.all(
      ["user-a", "user-b"].map((completedBy) =>
        repository.completeItem(tenantId, projectId, {
          itemId: checklist.items[0].id,
          completedBy,
        }),
      ),
    );

    const winners = results.filter((result) => result !== null);
    expect(winners).toHaveLength(1);
    expect(await repository.getByTenantAndProject(tenantId, projectId)).toEqual(
      winners[0],
    );
  });

  it("lets only one of two concurrent sign-offs win", async () => {
    const repository = createRepository();
    const checklist = await create(repository);
    const { projectId } = checklist;
    await completeAll(repository, checklist);

    const results = await Promise.all(
      ["user-a", "user-b"].map((signedOffBy) =>
        repository.signOff(tenantId, projectId, { signedOffBy }),
      ),
    );

    const winners = results.filter((result) => result !== null);
    expect(winners).toHaveLength(1);
    expect(await repository.getByTenantAndProject(tenantId, projectId)).toEqual(
      winners[0],
    );
  });

  it("lets a concurrent sign-off and replacement succeed for only one of them", async () => {
    const repository = createRepository();
    const checklist = await create(repository);
    const { projectId } = checklist;
    await completeAll(repository, checklist);

    const results = await Promise.all([
      repository.signOff(tenantId, projectId, { signedOffBy: "user-client" }),
      repository.createOrReplaceUnsigned({
        tenantId,
        projectId,
        labels: ["Checkout works"],
      }),
    ]);

    const winners = results.filter((result) => result !== null);
    expect(winners).toHaveLength(1);
    expect(await repository.getByTenantAndProject(tenantId, projectId)).toEqual(
      winners[0],
    );
  });

  it("leaves one checklist after two concurrent creations", async () => {
    const repository = createRepository();
    const projectId = randomUUID();

    const [first, second] = await Promise.all(
      [["Login works"], ["Checkout works"]].map((labels) =>
        repository.createOrReplaceUnsigned({ tenantId, projectId, labels }),
      ),
    );

    expect(first).not.toBeNull();
    expect(second).not.toBeNull();
    expect(second?.id).toBe(first?.id);
    const stored = await repository.getByTenantAndProject(tenantId, projectId);
    expect([first, second]).toContainEqual(stored);
  });
};
