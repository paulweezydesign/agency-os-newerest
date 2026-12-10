import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import type { ProjectRepository } from "../project-repository";

// Registers the Deposit cases every ProjectRepository has to pass. Call it
// inside a describe block. Both Tenants belong to the run: the caller picks
// them and removes their Projects afterwards when the repository is durable.
export const registerProjectDepositContract = (
  createRepository: () => ProjectRepository,
  { tenantId, otherTenantId }: { tenantId: string; otherTenantId: string },
) => {
  const setup = async () => {
    const repository = createRepository();
    const project = await repository.create({
      tenantId,
      clientId: `client-${randomUUID()}`,
      name: "Website redesign",
      budget: 25000,
      timelineStart: "2026-09-01",
      timelineEnd: "2026-12-01",
    });
    return { repository, project };
  };
  const newSessionId = () => `cs_test_${randomUUID().replace(/-/g, "")}`;

  it("credits a session once and reports a repeat as already credited", async () => {
    const { repository, project } = await setup();
    const sessionId = newSessionId();

    const first = await repository.creditDepositByTenantAndId(tenantId, project.id, {
      sessionId,
      amount: 1250.5,
    });
    const again = await repository.creditDepositByTenantAndId(tenantId, project.id, {
      sessionId,
      amount: 1250.5,
    });

    expect(first).toEqual({
      credited: true,
      project: expect.objectContaining({ id: project.id, depositTotal: 1250.5 }),
    });
    expect(again).toEqual({
      credited: false,
      project: expect.objectContaining({ id: project.id, depositTotal: 1250.5 }),
    });
    expect((await repository.getByTenantAndId(tenantId, project.id))?.depositTotal).toBe(1250.5);
  });

  it("adds up different sessions", async () => {
    const { repository, project } = await setup();

    await repository.creditDepositByTenantAndId(tenantId, project.id, {
      sessionId: newSessionId(),
      amount: 1000,
    });
    const second = await repository.creditDepositByTenantAndId(tenantId, project.id, {
      sessionId: newSessionId(),
      amount: 250,
    });

    expect(second?.project.depositTotal).toBe(1250);
  });

  it("credits a session once when three credits race", async () => {
    const { repository, project } = await setup();
    const deposit = { sessionId: newSessionId(), amount: 400 };

    const results = await Promise.all([
      repository.creditDepositByTenantAndId(tenantId, project.id, deposit),
      repository.creditDepositByTenantAndId(tenantId, project.id, deposit),
      repository.creditDepositByTenantAndId(tenantId, project.id, deposit),
    ]);

    expect(results.filter((result) => result?.credited)).toHaveLength(1);
    expect((await repository.getByTenantAndId(tenantId, project.id))?.depositTotal).toBe(400);
  });

  it("answers null for a Project of another Tenant or an unknown id and changes nothing", async () => {
    const { repository, project } = await setup();
    const deposit = { sessionId: newSessionId(), amount: 400 };

    expect(
      await repository.creditDepositByTenantAndId(otherTenantId, project.id, deposit),
    ).toBeNull();
    expect(
      await repository.creditDepositByTenantAndId(tenantId, "not-an-object-id", deposit),
    ).toBeNull();
    expect((await repository.getByTenantAndId(tenantId, project.id))?.depositTotal).toBe(0);
  });

  it.each([
    { label: "a zero amount", deposit: { sessionId: "cs_test_zero", amount: 0 } },
    { label: "a negative amount", deposit: { sessionId: "cs_test_negative", amount: -5 } },
    { label: "an amount that is not a number", deposit: { sessionId: "cs_test_nan", amount: Number.NaN } },
    { label: "an empty session id", deposit: { sessionId: "", amount: 5 } },
  ])("refuses $label and changes nothing", async ({ deposit }) => {
    const { repository, project } = await setup();

    await expect(
      repository.creditDepositByTenantAndId(tenantId, project.id, deposit),
    ).rejects.toThrow();
    expect((await repository.getByTenantAndId(tenantId, project.id))?.depositTotal).toBe(0);
  });
};
