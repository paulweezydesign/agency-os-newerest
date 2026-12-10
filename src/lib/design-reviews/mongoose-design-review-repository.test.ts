import { randomUUID } from "node:crypto";
import mongoose from "mongoose";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getDesignReviewModel } from "./design-review-model";
import {
  createDesignReviewService,
  DesignReviewStateError,
} from "./design-review-service";
import { createMongooseDesignReviewRepository } from "./mongoose-design-review-repository";
import { registerDesignReviewRepositoryContract } from "./testing/design-review-repository-contract";

const uri = process.env.MONGODB_TEST_URI;
// Explicit opt-in; never connect to a production or remote database from this suite.
const enabled =
  !!uri &&
  /^mongodb:\/\/(127\.0\.0\.1|localhost):\d+\/[^?]*test[^?]*(\?|$)/.test(uri);
const tenantId = `design-review-test-${randomUUID()}`;
const otherTenantId = `design-review-test-${randomUUID()}`;

describe.skipIf(!enabled)("Mongoose design review repository (opt-in)", () => {
  beforeAll(async () => {
    await mongoose.connect(uri!);
    await getDesignReviewModel().init();
  });
  afterAll(async () => {
    await getDesignReviewModel().deleteMany({
      tenantId: { $in: [tenantId, otherTenantId] },
    });
    await mongoose.disconnect();
  });

  registerDesignReviewRepositoryContract(createMongooseDesignReviewRepository, {
    tenantId,
    otherTenantId,
  });

  it("lets only one of two concurrent Client decisions succeed", async () => {
    const repository = createMongooseDesignReviewRepository();
    const projectId = `project-${randomUUID()}`;
    const service = createDesignReviewService({
      reviews: repository,
      projects: { get: async () => null },
    });
    const created = await repository.create({
      tenantId,
      projectId,
      title: "Homepage",
      assetUrl: "https://cdn.example.com/home.png",
    });
    const decide = (decision: "approve" | "reject") =>
      service.decide({
        tenantId,
        projectId,
        reviewId: created.id,
        decision,
        decidedBy: `client-${decision}`,
      });

    const results = await Promise.allSettled([
      decide("approve"),
      decide("reject"),
    ]);

    const winners = results.flatMap((result) =>
      result.status === "fulfilled" ? [result.value] : [],
    );
    const losers = results.flatMap((result) =>
      result.status === "rejected" ? [result.reason] : [],
    );
    expect(winners).toHaveLength(1);
    expect(losers).toHaveLength(1);
    expect(losers[0]).toBeInstanceOf(DesignReviewStateError);
    expect(await repository.getByTenantAndId(tenantId, created.id)).toEqual(
      winners[0],
    );
  });
});
