import { randomBytes, randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import type {
  DesignReviewCreateRecord,
  DesignReviewRepository,
} from "../design-review-repository";
import { designReviewSchema } from "../schemas";

const undecided = ["pending", "annotated"] as const;
const decidedAt = "2026-12-10T09:30:00.000Z";

/**
 * Test-only. Registers the cases every DesignReviewRepository has to pass, so
 * the in-memory double and the Mongoose repository are held to one contract.
 * Call it inside a describe block. Both Tenants belong to the run: the caller
 * picks them and removes their records afterwards when the store is durable.
 */
export const registerDesignReviewRepositoryContract = (
  createRepository: () => DesignReviewRepository,
  { tenantId, otherTenantId }: { tenantId: string; otherTenantId: string },
) => {
  // Each case works on its own Project, so cases never see each other's reviews.
  const newProjectId = () => `project-${randomUUID()}`;
  const record = (
    overrides: Partial<DesignReviewCreateRecord> = {},
  ): DesignReviewCreateRecord => ({
    tenantId,
    projectId: newProjectId(),
    title: "Homepage",
    assetUrl: "https://cdn.example.com/home.png",
    ...overrides,
  });

  it("creates a pending review with its own id and creation time and reads it back", async () => {
    const repository = createRepository();
    const input = record({ notes: "First pass" });

    const before = Date.now();
    const created = await repository.create(input);
    const after = Date.now();

    expect(created).toEqual({
      ...input,
      id: expect.any(String),
      status: "pending",
      createdAt: expect.any(String),
    });
    expect(created.id).not.toBe("");
    expect(new Date(created.createdAt).toISOString()).toBe(created.createdAt);
    expect(Date.parse(created.createdAt)).toBeGreaterThanOrEqual(before);
    expect(Date.parse(created.createdAt)).toBeLessThanOrEqual(after);
    // Optional fields are absent rather than null, and nothing else leaks out.
    expect(designReviewSchema.parse(created)).toEqual(created);
    expect(Object.values(created)).not.toContain(null);
    expect(await repository.getByTenantAndId(tenantId, created.id)).toEqual(
      created,
    );
  });

  it("keeps the Figma file details", async () => {
    const repository = createRepository();
    const figmaUrl = "https://www.figma.com/design/AbCdEf123/Homepage";
    const input = record({
      assetUrl: figmaUrl,
      figmaUrl,
      figmaFileKey: "AbCdEf123",
      figmaFileName: "Homepage Frame",
    });

    const created = await repository.create(input);

    expect(created).toMatchObject(input);
    expect(await repository.getByTenantAndId(tenantId, created.id)).toEqual(
      created,
    );
  });

  it("gives every review a different id", async () => {
    const repository = createRepository();
    const projectId = newProjectId();

    const first = await repository.create(record({ projectId }));
    const second = await repository.create(record({ projectId }));

    expect(second.id).not.toBe(first.id);
  });

  it("lists one Project's reviews oldest first, within one Tenant", async () => {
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
      repository.update(tenantId, id, undecided, {
        status: "rejected",
        decidedBy: "client-1",
        decidedAt,
      }),
    ).resolves.toBeNull();
  });

  it("answers null for an id that was never stored", async () => {
    const repository = createRepository();
    // Shaped like a stored id, so the lookup itself has to come back empty.
    const id = randomBytes(12).toString("hex");

    expect(await repository.getByTenantAndId(tenantId, id)).toBeNull();
    expect(
      await repository.update(tenantId, id, undecided, {
        status: "annotated",
        annotation: "Tighten spacing",
      }),
    ).toBeNull();
  });

  it("neither reads nor changes another Tenant's review", async () => {
    const repository = createRepository();
    const created = await repository.create(record());

    expect(
      await repository.getByTenantAndId(otherTenantId, created.id),
    ).toBeNull();
    expect(
      await repository.update(otherTenantId, created.id, undecided, {
        status: "approved",
        decidedBy: "client-2",
        decidedAt,
      }),
    ).toBeNull();
    expect(await repository.getByTenantAndId(tenantId, created.id)).toEqual(
      created,
    );
  });

  it("annotates a review and keeps the copy create returned unchanged", async () => {
    const repository = createRepository();
    const created = await repository.create(record());

    const annotated = await repository.update(tenantId, created.id, undecided, {
      status: "annotated",
      annotation: "Tighten spacing",
    });

    expect(annotated).toEqual({
      ...created,
      status: "annotated",
      annotation: "Tighten spacing",
    });
    expect(designReviewSchema.parse(annotated)).toEqual(annotated);
    expect(await repository.getByTenantAndId(tenantId, created.id)).toEqual(
      annotated,
    );
    expect(created.status).toBe("pending");
    expect(created.annotation).toBeUndefined();
  });

  it("records a decision and keeps the stored annotation when the patch leaves it undefined", async () => {
    const repository = createRepository();
    const created = await repository.create(record());
    await repository.update(tenantId, created.id, undecided, {
      status: "annotated",
      annotation: "Tighten spacing",
    });

    const decided = await repository.update(tenantId, created.id, undecided, {
      status: "approved",
      annotation: undefined,
      decidedBy: "client-1",
      decidedAt,
    });

    expect(decided).toEqual({
      ...created,
      status: "approved",
      annotation: "Tighten spacing",
      decidedBy: "client-1",
      decidedAt,
    });
    expect(designReviewSchema.parse(decided)).toEqual(decided);
    expect(await repository.getByTenantAndId(tenantId, created.id)).toEqual(
      decided,
    );
  });

  it("does not change a review whose status is not an expected one", async () => {
    const repository = createRepository();
    const created = await repository.create(record());

    expect(
      await repository.update(tenantId, created.id, ["annotated"], {
        status: "approved",
        decidedBy: "client-1",
        decidedAt,
      }),
    ).toBeNull();
    expect(await repository.getByTenantAndId(tenantId, created.id)).toEqual(
      created,
    );
  });

  it("refuses a second decision and an annotation after it, keeping the first decision", async () => {
    const repository = createRepository();
    const created = await repository.create(record());

    const first = await repository.update(tenantId, created.id, undecided, {
      status: "rejected",
      annotation: "Wrong palette",
      decidedBy: "client-1",
      decidedAt,
    });
    const second = await repository.update(tenantId, created.id, undecided, {
      status: "approved",
      decidedBy: "client-2",
      decidedAt,
    });
    const lateAnnotation = await repository.update(
      tenantId,
      created.id,
      undecided,
      { status: "annotated", annotation: "Too late" },
    );

    expect(first?.status).toBe("rejected");
    expect(second).toBeNull();
    expect(lateAnnotation).toBeNull();
    expect(await repository.getByTenantAndId(tenantId, created.id)).toEqual(
      first,
    );
  });

  it("lets exactly one of several concurrent decisions win", async () => {
    const repository = createRepository();
    const created = await repository.create(record());

    const results = await Promise.all(
      Array.from({ length: 8 }, (_, attempt) =>
        repository.update(tenantId, created.id, undecided, {
          status: attempt % 2 === 0 ? "approved" : "rejected",
          annotation: `Decision ${attempt}`,
          decidedBy: `client-${attempt}`,
          decidedAt,
        }),
      ),
    );

    const winners = results.filter((result) => result !== null);
    expect(winners).toHaveLength(1);
    // The stored review is the winner's alone, with nothing from the others.
    expect(await repository.getByTenantAndId(tenantId, created.id)).toEqual(
      winners[0],
    );
  });
};
