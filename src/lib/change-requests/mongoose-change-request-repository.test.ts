import { randomUUID } from "node:crypto";
import mongoose from "mongoose";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getChangeRequestModel } from "./change-request-model";
import {
  ChangeRequestStateError,
  createChangeRequestService,
} from "./change-request-service";
import { createMongooseChangeRequestRepository } from "./mongoose-change-request-repository";
import { registerChangeRequestRepositoryContract } from "./testing/change-request-repository-contract";

const uri = process.env.MONGODB_TEST_URI;
// Explicit opt-in; never connect to a production or remote database from this suite.
const enabled =
  !!uri &&
  /^mongodb:\/\/(127\.0\.0\.1|localhost):\d+\/[^?]*test[^?]*(\?|$)/.test(uri);
const tenantId = `change-request-test-${randomUUID()}`;
const otherTenantId = `change-request-test-${randomUUID()}`;

describe.skipIf(!enabled)("Mongoose change request repository (opt-in)", () => {
  beforeAll(async () => {
    await mongoose.connect(uri!);
    await getChangeRequestModel().init();
  });
  afterAll(async () => {
    await getChangeRequestModel().deleteMany({
      tenantId: { $in: [tenantId, otherTenantId] },
    });
    await mongoose.disconnect();
  });

  registerChangeRequestRepositoryContract(
    createMongooseChangeRequestRepository,
    { tenantId, otherTenantId },
  );

  it("lets only one of the agency and the Client decide the same request", async () => {
    const repository = createMongooseChangeRequestRepository();
    const service = createChangeRequestService({
      changeRequests: repository,
      projects: { get: async () => null },
    });
    const created = await repository.create({
      tenantId,
      projectId: `project-${randomUUID()}`,
      title: "Add a blog",
      scopeImpact: "One new section",
      timelineImpact: "One more week",
      budgetImpact: 1500,
      status: "pending_client",
      createdBy: "operator-1",
      createdByRole: "agency",
    });
    const decide = (actorRole: "agency" | "client") =>
      service.decide({
        tenantId,
        projectId: created.projectId,
        changeRequestId: created.id,
        decision: actorRole === "client" ? "approve" : "reject",
        actorId: `${actorRole}-1`,
        actorRole,
      });

    const results = await Promise.allSettled([
      decide("client"),
      decide("agency"),
    ]);

    const winners = results.flatMap((result) =>
      result.status === "fulfilled" ? [result.value] : [],
    );
    const losers = results.flatMap((result) =>
      result.status === "rejected" ? [result.reason] : [],
    );
    expect(winners).toHaveLength(1);
    expect(losers).toHaveLength(1);
    expect(losers[0]).toBeInstanceOf(ChangeRequestStateError);
    expect(await repository.getByTenantAndId(tenantId, created.id)).toEqual(
      winners[0],
    );
  });
});
