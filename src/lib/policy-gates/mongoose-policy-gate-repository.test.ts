import { randomUUID } from "node:crypto";
import mongoose from "mongoose";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { createMongoosePolicyGateRepository } from "./mongoose-policy-gate-repository";
import { getPolicyGateModel } from "./policy-gate-model";
import { hasSowSnapshot, SOW_SNAPSHOT_KEY, SOW_SNAPSHOT_VERSION } from "./schemas";

const uri = process.env.MONGODB_TEST_URI;
// Explicit opt-in; never connect to a production or remote database from this suite.
const enabled =
  !!uri &&
  /^mongodb:\/\/(127\.0\.0\.1|localhost):\d+\/[^?]*test[^?]*(\?|$)/.test(uri);
const tenantId = `policy-gate-test-${randomUUID()}`;
const otherTenantId = `${tenantId}-other`;

const sowRequest = (payload: Record<string, unknown>) => ({
  tenantId,
  actionType: "sow_send" as const,
  payload,
  projectId: "project-1",
  requestedBy: "operator-1",
  correlationId: randomUUID(),
});

describe.skipIf(!enabled)("Mongoose policy gate repository (opt-in)", () => {
  beforeAll(async () => {
    await mongoose.connect(uri!);
  });
  afterAll(async () => {
    await getPolicyGateModel().deleteMany({ tenantId: { $in: [tenantId, otherTenantId] } });
    await mongoose.disconnect();
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("stores one gate per request key and tenant, and says which call stored it", async () => {
    const repository = createMongoosePolicyGateRepository();
    const requestKey = `form-${randomUUID()}`;
    const record = { ...sowRequest({ artifactId: "artifact-3" }), requestKey };

    const [one, two] = await Promise.all([repository.createOnce(record), repository.createOnce(record)]);
    const again = await repository.createOnce(record);
    const elsewhere = await repository.createOnce({ ...record, tenantId: otherTenantId });

    expect([one.created, two.created].sort()).toEqual([false, true]);
    expect(again.created).toBe(false);
    expect(new Set([one.gate.id, two.gate.id, again.gate.id]).size).toBe(1);
    expect(await getPolicyGateModel().countDocuments({ tenantId, requestKey })).toBe(1);
    expect(elsewhere.created).toBe(true);
    expect(elsewhere.gate).toMatchObject({ tenantId: otherTenantId, requestKey });
    expect(elsewhere.gate.id).not.toBe(one.gate.id);
  });

  // The service writes a gate's request entry and notice only when this says it stored the gate.
  it("stores every gate requested without a key, and says it stored it", async () => {
    const repository = createMongoosePolicyGateRepository();
    const record = sowRequest({ artifactId: "artifact-4" });

    const one = await repository.createOnce(record);
    const two = await repository.createOnce(record);

    expect([one.created, two.created]).toEqual([true, true]);
    expect(one.gate.id).not.toBe(two.gate.id);
  });

  it("answers the stored gate, not stored by this call, when its keyed write loses a duplicate-key race", async () => {
    const repository = createMongoosePolicyGateRepository();
    const record = { ...sowRequest({ artifactId: "artifact-5" }), requestKey: `form-${randomUUID()}` };
    const stored = await repository.createOnce(record);
    // MongoDB retries such an upsert itself, so the driver's duplicate-key error is forced here.
    vi.spyOn(getPolicyGateModel(), "findOneAndUpdate").mockReturnValueOnce({
      exec: async () => {
        throw Object.assign(new Error("E11000 duplicate key error"), { code: 11000 });
      },
    } as never);

    expect(await repository.createOnce(record)).toEqual({ gate: stored.gate, created: false });
  });

  // Approval sends a SOW only when the stored payload still carries the marker
  // exactly as written, so a marker MongoDB handed back changed would refuse
  // every SOW send.
  it("reads a stored SOW snapshot back with its marker, for a plain and a keyed request", async () => {
    const repository = createMongoosePolicyGateRepository();
    const payload = {
      artifactId: "artifact-1",
      projectId: "project-1",
      to: "owner@client.test",
      subject: "Statement of work: Website",
      body: "Scope.",
      clientId: "client-1",
      [SOW_SNAPSHOT_KEY]: SOW_SNAPSHOT_VERSION,
    };

    const plain = await repository.create(sowRequest(payload));
    const keyed = await repository.create({
      ...sowRequest(payload),
      requestKey: `sow-${randomUUID()}`,
    });

    for (const created of [plain, keyed]) {
      const stored = await repository.getByTenantAndId(tenantId, created.id);
      expect(stored?.payload).toEqual(payload);
      expect(hasSowSnapshot(stored?.payload ?? {})).toBe(true);
    }
    const pending = await repository.listPendingByTenant(tenantId);
    expect(pending.filter((gate) => hasSowSnapshot(gate.payload))).toHaveLength(2);
  });

  it("reads a payload stored without the marker back without one", async () => {
    const repository = createMongoosePolicyGateRepository();
    const created = await repository.create(
      sowRequest({
        artifactId: "artifact-2",
        to: "someone@else.test",
        subject: "Not the SOW",
        body: "Other text",
      }),
    );

    const stored = await repository.getByTenantAndId(tenantId, created.id);
    expect(stored?.payload).not.toHaveProperty(SOW_SNAPSHOT_KEY);
    expect(hasSowSnapshot(stored?.payload ?? {})).toBe(false);
  });
});
