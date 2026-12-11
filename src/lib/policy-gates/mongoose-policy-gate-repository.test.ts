import { randomUUID } from "node:crypto";
import mongoose from "mongoose";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createMongoosePolicyGateRepository } from "./mongoose-policy-gate-repository";
import { getPolicyGateModel } from "./policy-gate-model";
import { hasSowSnapshot, SOW_SNAPSHOT_KEY, SOW_SNAPSHOT_VERSION } from "./schemas";

const uri = process.env.MONGODB_TEST_URI;
// Explicit opt-in; never connect to a production or remote database from this suite.
const enabled =
  !!uri &&
  /^mongodb:\/\/(127\.0\.0\.1|localhost):\d+\/[^?]*test[^?]*(\?|$)/.test(uri);
const tenantId = `policy-gate-test-${randomUUID()}`;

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
    await getPolicyGateModel().deleteMany({ tenantId });
    await mongoose.disconnect();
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
