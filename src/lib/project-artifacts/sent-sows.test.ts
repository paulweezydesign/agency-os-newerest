import { randomUUID } from "node:crypto";
import mongoose from "mongoose";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createMongoosePolicyGateRepository } from "@/lib/policy-gates/mongoose-policy-gate-repository";
import { getPolicyGateModel } from "@/lib/policy-gates/policy-gate-model";
import type { PolicyGateActionType } from "@/lib/policy-gates/schemas";
import { createMongooseSentSowReader } from "./sent-sows";

const uri = process.env.MONGODB_TEST_URI;
// Explicit opt-in; never connect to a production or remote database from this suite.
const enabled =
  !!uri &&
  /^mongodb:\/\/(127\.0\.0\.1|localhost):\d+\/[^?]*test[^?]*(\?|$)/.test(uri);
const tenantId = `sent-sow-test-${randomUUID()}`;
const otherTenantId = `sent-sow-test-other-${randomUUID()}`;
const gates = createMongoosePolicyGateRepository();

const request = (
  artifactId: string,
  { tenant = tenantId, actionType = "sow_send", dryRun = false }: {
    tenant?: string;
    actionType?: PolicyGateActionType;
    dryRun?: boolean;
  } = {},
) =>
  gates.create({
    tenantId: tenant,
    actionType,
    payload: { artifactId, projectId: "project-1" },
    projectId: "project-1",
    requestedBy: "operator-1",
    correlationId: randomUUID(),
    dryRun,
  });

const approve = async (artifactId: string, options?: Parameters<typeof request>[1]) => {
  const gate = await request(artifactId, options);
  await gates.applyDecision(gate.tenantId, gate.id, {
    status: "approved",
    decidedBy: "operator-1",
    effectRan: false,
  });
  return gate;
};

const send = async (artifactId: string, options?: Parameters<typeof request>[1]) => {
  const gate = await approve(artifactId, options);
  await gates.completeEffect(gate.tenantId, gate.id, { provider: "resend", id: `email-${randomUUID()}` });
};

describe.skipIf(!enabled)("Mongoose sent SOW reader (opt-in)", () => {
  beforeAll(async () => {
    await mongoose.connect(uri!);
  });
  afterAll(async () => {
    await getPolicyGateModel().deleteMany({ tenantId: { $in: [tenantId, otherTenantId] } });
    await mongoose.disconnect();
  });

  it("counts a SOW as sent only once its send was approved and Resend accepted the email", async () => {
    await send("artifact-sent");
    await send("artifact-sent");
    await request("artifact-pending");
    const denied = await request("artifact-denied");
    await gates.applyDecision(tenantId, denied.id, { status: "denied", decidedBy: "operator-1", effectRan: false });
    await approve("artifact-running");
    const failed = await approve("artifact-failed");
    await gates.failEffect(tenantId, failed.id, "failed", "Resend refused the email");
    // Resend answered with an email id, but AgencyOS could not record the outcome.
    const unknown = await approve("artifact-unknown");
    await gates.failEffect(tenantId, unknown.id, "unknown", "Not confirmed", { provider: "resend", id: "email-unconfirmed" });
    const dryRun = await approve("artifact-dry-run", { dryRun: true });
    await gates.completeDryRun(tenantId, dryRun.id);
    // As stored before AgencyOS recorded an effect's outcome: done, with no Resend email id.
    await getPolicyGateModel().create({
      tenantId, actionType: "sow_send", status: "approved", payload: { artifactId: "artifact-legacy" },
      requestedBy: "operator-1", correlationId: randomUUID(), effectRan: true,
    });
    await send("artifact-other-tenant", { tenant: otherTenantId });
    await send("artifact-client-email", { actionType: "client_email" });
    await send("artifact-not-asked");

    const asked = [
      "artifact-sent", "artifact-pending", "artifact-denied", "artifact-running",
      "artifact-failed", "artifact-unknown", "artifact-dry-run", "artifact-legacy",
      "artifact-other-tenant", "artifact-client-email",
    ];
    const reader = createMongooseSentSowReader();

    expect(await reader.listSent(tenantId, asked)).toEqual(["artifact-sent"]);
    expect(await reader.listSent(otherTenantId, asked)).toEqual(["artifact-other-tenant"]);
    expect(await reader.listSent(tenantId, [])).toEqual([]);
  });
});
