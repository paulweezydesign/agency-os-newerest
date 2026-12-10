import { randomUUID } from "node:crypto";
import mongoose from "mongoose";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createMongooseUatRepository } from "./mongoose-uat-repository";
import { registerUatRepositoryContract } from "./testing/uat-repository-contract";
import { getUatChecklistModel } from "./uat-checklist-model";
import { createUatService, UatStateError } from "./uat-service";

const uri = process.env.MONGODB_TEST_URI;
// Explicit opt-in; never connect to a production or remote database from this suite.
const enabled =
  !!uri &&
  /^mongodb:\/\/(127\.0\.0\.1|localhost):\d+\/[^?]*test[^?]*(\?|$)/.test(uri);
const tenantId = `uat-test-${randomUUID()}`;
const otherTenantId = `uat-test-${randomUUID()}`;

describe.skipIf(!enabled)("Mongoose UAT repository (opt-in)", () => {
  beforeAll(async () => {
    await mongoose.connect(uri!);
    await getUatChecklistModel().init();
  });
  afterAll(async () => {
    await getUatChecklistModel().deleteMany({
      tenantId: { $in: [tenantId, otherTenantId] },
    });
    await mongoose.disconnect();
  });

  registerUatRepositoryContract({
    createRepository: createMongooseUatRepository,
    tenantId,
    otherTenantId,
  });

  it("stores one document per Tenant and Project", async () => {
    const repository = createMongooseUatRepository();
    const projectId = `project-${randomUUID()}`;

    await Promise.all(
      [["Login works"], ["Checkout works"], ["Billing page loads"]].map(
        (labels) =>
          repository.createOrReplaceUnsigned({ tenantId, projectId, labels }),
      ),
    );

    expect(
      await getUatChecklistModel().countDocuments({ tenantId, projectId }),
    ).toBe(1);
  });

  it("reports the losing concurrent sign-off as a state error", async () => {
    const repository = createMongooseUatRepository();
    const service = createUatService({
      checklists: repository,
      projects: { get: async () => null },
    });
    const projectId = `project-${randomUUID()}`;
    const created = await repository.createOrReplaceUnsigned({
      tenantId,
      projectId,
      labels: ["Login works"],
    });
    await repository.completeItem(tenantId, projectId, {
      itemId: created!.items[0].id,
      completedBy: "user-client",
    });

    const results = await Promise.allSettled(
      ["user-a", "user-b"].map((actorId) =>
        service.signOff({ tenantId, projectId, actorId }),
      ),
    );

    const winners = results.flatMap((result) =>
      result.status === "fulfilled" ? [result.value] : [],
    );
    const losers = results.flatMap((result) =>
      result.status === "rejected" ? [result.reason] : [],
    );
    expect(winners).toHaveLength(1);
    expect(losers).toHaveLength(1);
    expect(losers[0]).toBeInstanceOf(UatStateError);
    expect(await repository.getByTenantAndProject(tenantId, projectId)).toEqual(
      winners[0],
    );
  });
});
