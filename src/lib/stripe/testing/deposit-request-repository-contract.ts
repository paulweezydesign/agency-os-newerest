import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import {
  DepositRequestConflictError,
  type DepositRequestCreateRecord,
  type DepositRequestRepository,
} from "../deposit-request-repository";
import { depositRequestSchema } from "../deposit-request-schemas";

// Registers the cases every DepositRequestRepository has to pass. Call it inside
// a describe block. Both Tenants belong to the run: the caller picks them and
// removes their records afterwards when the repository is durable.
export const registerDepositRequestRepositoryContract = (
  createRepository: () => DepositRequestRepository,
  { tenantId, otherTenantId }: { tenantId: string; otherTenantId: string },
) => {
  const record = (
    overrides: Partial<DepositRequestCreateRecord> = {},
  ): DepositRequestCreateRecord => {
    const sessionId = `cs_test_${randomUUID().replace(/-/g, "")}`;
    return {
      tenantId,
      projectId: `project-${randomUUID()}`,
      gateId: `gate-${randomUUID()}`,
      sessionId,
      url: `https://checkout.stripe.com/c/pay/${sessionId}`,
      amount: 1250.5,
      currency: "usd",
      ...overrides,
    };
  };

  it("is ready to store requests", async () => {
    await expect(createRepository().ready()).resolves.toBeUndefined();
  });

  it("stores an open request and finds it by session id", async () => {
    const repository = createRepository();
    const input = record();

    const created = await repository.create(input);

    expect(created).toEqual({
      ...input,
      id: expect.any(String),
      status: "open",
      createdAt: expect.any(String),
    });
    expect(depositRequestSchema.parse(created)).toEqual(created);
    expect(await repository.getBySessionId(input.sessionId)).toEqual(created);
    expect(await repository.getBySessionId(`cs_test_${randomUUID()}`)).toBeNull();
  });

  it("keeps the expiry Stripe reported, and stores none for a request without one", async () => {
    const repository = createRepository();
    const input = record({ expiresAt: "2026-12-11T10:00:00.000Z" });
    const without = record();

    const created = await repository.create(input);
    await repository.create(without);

    expect(created.expiresAt).toBe("2026-12-11T10:00:00.000Z");
    expect(depositRequestSchema.parse(created)).toEqual(created);
    expect(await repository.getBySessionId(input.sessionId)).toEqual(created);
    expect(await repository.getBySessionId(without.sessionId)).not.toHaveProperty("expiresAt");
  });

  it("returns the stored request when the same gate stores the same session again", async () => {
    const repository = createRepository();
    const input = record();

    const results = await Promise.all([repository.create(input), repository.create(input)]);

    expect(results[1]).toEqual(results[0]);
    expect(await repository.listByProject(tenantId, input.projectId)).toHaveLength(1);
  });

  it("refuses a second session for the same gate", async () => {
    const repository = createRepository();
    const first = record();
    await repository.create(first);

    const second = record({ projectId: first.projectId, gateId: first.gateId });
    await expect(repository.create(second)).rejects.toBeInstanceOf(DepositRequestConflictError);
    expect(await repository.getBySessionId(second.sessionId)).toBeNull();
  });

  it("refuses a session already stored for another gate", async () => {
    const repository = createRepository();
    const first = record();
    await repository.create(first);

    await expect(repository.create(record({ sessionId: first.sessionId })))
      .rejects.toBeInstanceOf(DepositRequestConflictError);
  });

  it.each([
    { label: "a zero amount", overrides: { amount: 0 } },
    { label: "a fraction of a cent", overrides: { amount: 10.005 } },
    { label: "an empty session id", overrides: { sessionId: "" } },
    { label: "an amount Stripe cannot charge", overrides: { amount: 10_000_000_000 } },
    { label: "an expiry that is not a date", overrides: { expiresAt: "tomorrow" } },
  ])("refuses $label", async ({ overrides }) => {
    const repository = createRepository();
    const input = record(overrides);

    await expect(repository.create(input)).rejects.toThrow();
    expect(await repository.listByProject(tenantId, input.projectId)).toEqual([]);
  });

  it("lists a Project's requests newest first, within the Tenant", async () => {
    const repository = createRepository();
    const projectId = `project-${randomUUID()}`;
    const older = await repository.create(record({ projectId }));
    const newer = await repository.create(record({ projectId }));
    await repository.create(record({ projectId, tenantId: otherTenantId }));

    expect((await repository.listByProject(tenantId, projectId)).map((request) => request.id))
      .toEqual([newer.id, older.id]);
    expect(await repository.listByProject(tenantId, `project-${randomUUID()}`)).toEqual([]);
  });

  it("marks an open request paid once, even when two calls race", async () => {
    const repository = createRepository();
    const input = record();
    await repository.create(input);

    const results = await Promise.all([
      repository.markPaid(input.sessionId),
      repository.markPaid(input.sessionId),
    ]);

    expect(results.filter((result) => result !== null)).toEqual([
      expect.objectContaining({ sessionId: input.sessionId, status: "paid" }),
    ]);
    expect((await repository.getBySessionId(input.sessionId))?.status).toBe("paid");
    expect(await repository.markPaid(input.sessionId)).toBeNull();
    expect(await repository.markPaid(`cs_test_${randomUUID()}`)).toBeNull();
  });

  it("moves an open request to processing once, and a processing one to paid", async () => {
    const repository = createRepository();
    const input = record();
    await repository.create(input);

    const results = await Promise.all([
      repository.markProcessing(input.sessionId),
      repository.markProcessing(input.sessionId),
    ]);

    expect(results.filter((result) => result !== null)).toEqual([
      expect.objectContaining({ sessionId: input.sessionId, status: "processing" }),
    ]);
    expect(depositRequestSchema.parse(results.find(Boolean))).toBeTruthy();
    expect(await repository.markPaid(input.sessionId)).toMatchObject({ status: "paid" });
    // A late completed event cannot take a paid request back to processing.
    expect(await repository.markProcessing(input.sessionId)).toBeNull();
    expect(await repository.markFailed(input.sessionId)).toBeNull();
    expect((await repository.getBySessionId(input.sessionId))?.status).toBe("paid");
  });

  it("fails a processing request once, and only a payment moves a failed one on", async () => {
    const repository = createRepository();
    const input = record();
    await repository.create(input);
    await repository.markProcessing(input.sessionId);

    const results = await Promise.all([
      repository.markFailed(input.sessionId),
      repository.markFailed(input.sessionId),
    ]);

    expect(results.filter((result) => result !== null)).toEqual([
      expect.objectContaining({ sessionId: input.sessionId, status: "failed" }),
    ]);
    expect(await repository.markProcessing(input.sessionId)).toBeNull();
    expect(await repository.markFailed(input.sessionId)).toBeNull();
    expect((await repository.getBySessionId(input.sessionId))?.status).toBe("failed");
    expect(await repository.markFailed(`cs_test_${randomUUID()}`)).toBeNull();
    expect(await repository.markProcessing(`cs_test_${randomUUID()}`)).toBeNull();
  });

  it("marks a failed request paid once, even when two calls race, and nothing moves it on", async () => {
    const repository = createRepository();
    const input = record();
    await repository.create(input);
    await repository.markProcessing(input.sessionId);
    await repository.markFailed(input.sessionId);

    const results = await Promise.all([
      repository.markPaid(input.sessionId),
      repository.markPaid(input.sessionId),
    ]);

    expect(results.filter((result) => result !== null)).toEqual([
      expect.objectContaining({ sessionId: input.sessionId, status: "paid" }),
    ]);
    expect(depositRequestSchema.parse(results.find(Boolean))).toBeTruthy();
    expect(await repository.markPaid(input.sessionId)).toBeNull();
    expect(await repository.markFailed(input.sessionId)).toBeNull();
    expect(await repository.markProcessing(input.sessionId)).toBeNull();
    expect((await repository.getBySessionId(input.sessionId))?.status).toBe("paid");
  });

  it("fails an open request whose completed event has not arrived, and keeps it failed when it does", async () => {
    const repository = createRepository();
    const input = record();
    await repository.create(input);

    expect(await repository.markFailed(input.sessionId)).toMatchObject({ status: "failed" });
    expect(await repository.markProcessing(input.sessionId)).toBeNull();
    expect((await repository.getBySessionId(input.sessionId))?.status).toBe("failed");
    expect(await repository.markPaid(input.sessionId)).toMatchObject({ status: "paid" });
  });

  it("does not fail a paid request", async () => {
    const repository = createRepository();
    const input = record();
    await repository.create(input);
    await repository.markPaid(input.sessionId);

    expect(await repository.markFailed(input.sessionId)).toBeNull();
    expect((await repository.getBySessionId(input.sessionId))?.status).toBe("paid");
  });
};
