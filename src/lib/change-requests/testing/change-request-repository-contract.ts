import { randomBytes, randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import type { ChangeRequestRepository } from "../change-request-repository";
import { changeRequestSchema, changeRequestStatusSchema } from "../schemas";

type CreateRecord = Parameters<ChangeRequestRepository["create"]>[0];

const undecided = ["draft", "pending_agency", "pending_client"] as const;
const decidedAt = "2026-12-10T09:30:00.000Z";

// Registers the cases every ChangeRequestRepository has to pass. Call it inside
// a describe block. Both Tenants belong to the run: the caller picks them and
// removes their records afterwards when the repository is durable.
export const registerChangeRequestRepositoryContract = (
  createRepository: () => ChangeRequestRepository,
  { tenantId, otherTenantId }: { tenantId: string; otherTenantId: string },
) => {
  const newProjectId = () => `project-${randomUUID()}`;
  const record = (overrides: Partial<CreateRecord> = {}): CreateRecord => ({
    tenantId,
    projectId: newProjectId(),
    title: "Add a blog",
    scopeImpact: "One new section",
    timelineImpact: "One more week",
    budgetImpact: 1500,
    status: "pending_client",
    createdBy: "operator-1",
    createdByRole: "agency",
    ...overrides,
  });

  it("creates a record with its own id and creation time and reads it back", async () => {
    const repository = createRepository();
    const input = record();

    const before = Date.now();
    const created = await repository.create(input);
    const after = Date.now();

    expect(created).toEqual({
      ...input,
      id: expect.any(String),
      createdAt: expect.any(String),
    });
    expect(created.id).not.toBe("");
    expect(new Date(created.createdAt).toISOString()).toBe(created.createdAt);
    expect(Date.parse(created.createdAt)).toBeGreaterThanOrEqual(before);
    expect(Date.parse(created.createdAt)).toBeLessThanOrEqual(after);
    // Optional fields are absent rather than null, and nothing else leaks out.
    expect(changeRequestSchema.parse(created)).toEqual(created);
    expect(await repository.getByTenantAndId(tenantId, created.id)).toEqual(
      created,
    );
  });

  it("gives every record a different id", async () => {
    const repository = createRepository();
    const projectId = newProjectId();

    const first = await repository.create(record({ projectId }));
    const second = await repository.create(record({ projectId }));

    expect(second.id).not.toBe(first.id);
  });

  it.each(changeRequestStatusSchema.options)(
    "stores the %s status",
    async (status) => {
      const repository = createRepository();

      const created = await repository.create(record({ status }));

      expect(created.status).toBe(status);
      expect(
        (await repository.getByTenantAndId(tenantId, created.id))?.status,
      ).toBe(status);
    },
  );

  it.each([0, -250.5])("keeps a budget impact of %d", async (budgetImpact) => {
    const repository = createRepository();

    const created = await repository.create(record({ budgetImpact }));

    expect(created.budgetImpact).toBe(budgetImpact);
    expect(
      (await repository.getByTenantAndId(tenantId, created.id))?.budgetImpact,
    ).toBe(budgetImpact);
  });

  it("lists one Project's records oldest first, within one Tenant", async () => {
    const repository = createRepository();
    const projectId = newProjectId();
    const first = await repository.create(record({ projectId, title: "First" }));
    const second = await repository.create(
      record({ projectId, title: "Second" }),
    );
    const third = await repository.create(record({ projectId, title: "Third" }));
    await repository.create(record({ title: "Another Project" }));
    const foreign = await repository.create(
      record({ tenantId: otherTenantId, projectId, title: "Another Tenant" }),
    );

    expect(await repository.listByProject(tenantId, projectId)).toEqual([
      first,
      second,
      third,
    ]);
    expect(await repository.listByProject(otherTenantId, projectId)).toEqual([
      foreign,
    ]);
    expect(await repository.listByProject(tenantId, newProjectId())).toEqual(
      [],
    );
  });

  it.each([
    "",
    "not-an-id",
    "507f1f77bcf86cd79943901",
    "507f1f77bcf86cd79943901z",
    '{"$ne":null}',
  ])("answers null for the malformed id %j", async (id) => {
    const repository = createRepository();

    await expect(
      repository.getByTenantAndId(tenantId, id),
    ).resolves.toBeNull();
    await expect(
      repository.update(
        tenantId,
        id,
        { projectId: newProjectId(), status: undecided },
        { status: "rejected", decidedAt },
      ),
    ).resolves.toBeNull();
  });

  it("answers null for an id that was never stored", async () => {
    const repository = createRepository();
    // Shaped like a stored id, so the lookup itself has to come back empty.
    const id = randomBytes(12).toString("hex");

    expect(await repository.getByTenantAndId(tenantId, id)).toBeNull();
    expect(
      await repository.update(
        tenantId,
        id,
        { projectId: newProjectId(), status: undecided },
        { status: "rejected", decidedAt },
      ),
    ).toBeNull();
  });

  it("neither reads nor changes another Tenant's record", async () => {
    const repository = createRepository();
    const created = await repository.create(record());

    expect(
      await repository.getByTenantAndId(otherTenantId, created.id),
    ).toBeNull();
    expect(
      await repository.update(
        otherTenantId,
        created.id,
        { projectId: created.projectId, status: undecided },
        { status: "rejected", agencyApprovedBy: "operator-2", decidedAt },
      ),
    ).toBeNull();
    expect(await repository.getByTenantAndId(tenantId, created.id)).toEqual(
      created,
    );
  });

  it("does not change a record that belongs to another Project", async () => {
    const repository = createRepository();
    const created = await repository.create(record());

    expect(
      await repository.update(
        tenantId,
        created.id,
        { projectId: newProjectId(), status: undecided },
        { status: "rejected", agencyApprovedBy: "operator-2", decidedAt },
      ),
    ).toBeNull();
    expect(await repository.getByTenantAndId(tenantId, created.id)).toEqual(
      created,
    );
  });

  it("does not change a record whose status is not an expected one", async () => {
    const repository = createRepository();
    const created = await repository.create(record());

    expect(
      await repository.update(
        tenantId,
        created.id,
        { projectId: created.projectId, status: ["pending_agency"] },
        { status: "approved", agencyApprovedBy: "operator-2", decidedAt },
      ),
    ).toBeNull();
    expect(await repository.getByTenantAndId(tenantId, created.id)).toEqual(
      created,
    );
  });

  it("applies the patch to a record in an expected status", async () => {
    const repository = createRepository();
    const created = await repository.create(record());

    const updated = await repository.update(
      tenantId,
      created.id,
      { projectId: created.projectId, status: ["pending_client"] },
      { status: "approved", clientApprovedBy: "client-1", decidedAt },
    );

    expect(updated).toEqual({
      ...created,
      status: "approved",
      clientApprovedBy: "client-1",
      decidedAt,
    });
    expect(changeRequestSchema.parse(updated)).toEqual(updated);
    expect(await repository.getByTenantAndId(tenantId, created.id)).toEqual(
      updated,
    );
    // What create returned is a copy; the update did not reach into it.
    expect(created.status).toBe("pending_client");
    expect(created.decidedAt).toBeUndefined();
  });

  it("keeps a stored field when the patch leaves it undefined", async () => {
    const repository = createRepository();
    const created = await repository.create(
      record({
        status: "pending_agency",
        createdBy: "client-1",
        createdByRole: "client",
        clientApprovedBy: "client-1",
      }),
    );

    const updated = await repository.update(
      tenantId,
      created.id,
      { projectId: created.projectId, status: ["pending_agency"] },
      {
        status: "approved",
        agencyApprovedBy: "operator-1",
        clientApprovedBy: undefined,
        decidedAt,
      },
    );

    expect(updated).toEqual({
      ...created,
      status: "approved",
      agencyApprovedBy: "operator-1",
      clientApprovedBy: "client-1",
      decidedAt,
    });
  });

  it("refuses a second decision and keeps the first", async () => {
    const repository = createRepository();
    const created = await repository.create(record());
    const expected = { projectId: created.projectId, status: undecided };

    const first = await repository.update(tenantId, created.id, expected, {
      status: "approved",
      clientApprovedBy: "client-1",
      decidedAt,
    });
    const second = await repository.update(tenantId, created.id, expected, {
      status: "rejected",
      agencyApprovedBy: "operator-1",
      decidedAt,
    });

    expect(first?.status).toBe("approved");
    expect(second).toBeNull();
    expect(await repository.getByTenantAndId(tenantId, created.id)).toEqual(
      first,
    );
  });

  it("lets exactly one of several concurrent decisions win", async () => {
    const repository = createRepository();
    const created = await repository.create(record());
    const expected = { projectId: created.projectId, status: undecided };

    const results = await Promise.all(
      Array.from({ length: 8 }, (_, attempt) =>
        repository.update(
          tenantId,
          created.id,
          expected,
          attempt % 2 === 0
            ? {
                status: "approved",
                clientApprovedBy: `client-${attempt}`,
                decidedAt,
              }
            : {
                status: "rejected",
                agencyApprovedBy: `operator-${attempt}`,
                decidedAt,
              },
        ),
      ),
    );

    const winners = results.filter((result) => result !== null);
    expect(winners).toHaveLength(1);
    // The stored record is the winner's alone, with nothing from the others.
    expect(await repository.getByTenantAndId(tenantId, created.id)).toEqual(
      winners[0],
    );
  });
};
