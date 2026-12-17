import { randomUUID } from "node:crypto";
import mongoose from "mongoose";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createMongooseProjectRepository } from "./mongoose-project-repository";
import { getProjectModel } from "./project-model";

const uri = process.env.MONGODB_TEST_URI;
// Explicit opt-in; never connect to a production or remote database from this suite.
const enabled =
  !!uri &&
  /^mongodb:\/\/(127\.0\.0\.1|localhost):\d+\/[^?]*test[^?]*(\?|$)/.test(uri);
const tenantId = `project-spend-test-${randomUUID()}`;

describe.skipIf(!enabled)("Mongoose project repository spend (opt-in)", () => {
  beforeAll(async () => {
    await mongoose.connect(uri!);
    await getProjectModel().init();
  });
  afterAll(async () => {
    await getProjectModel().deleteMany({ tenantId });
    await mongoose.disconnect();
  });

  const createProject = () =>
    createMongooseProjectRepository().create({
      tenantId,
      clientId: "client-synthetic",
      name: "Synthetic project",
      budget: 1000,
      timelineStart: "2026-09-01",
      timelineEnd: "2026-12-01",
    });

  it("counts every one of twenty spends added at once", async () => {
    const repository = createMongooseProjectRepository();
    const project = await createProject();

    await Promise.all(
      Array.from({ length: 20 }, () => repository.addSpendByTenantAndId(tenantId, project.id, 1)),
    );

    expect((await repository.getByTenantAndId(tenantId, project.id))?.spend).toBe(20);
  });

  it("subtracts a negative amount and returns the Project after the change", async () => {
    const repository = createMongooseProjectRepository();
    const project = await createProject();
    await repository.addSpendByTenantAndId(tenantId, project.id, 30);

    const updated = await repository.addSpendByTenantAndId(tenantId, project.id, -10);

    expect(updated?.spend).toBe(20);
  });

  it("changes nothing in another tenant and answers null", async () => {
    const repository = createMongooseProjectRepository();
    const project = await createProject();

    expect(await repository.addSpendByTenantAndId(`${tenantId}-other`, project.id, 5)).toBeNull();
    expect((await repository.getByTenantAndId(tenantId, project.id))?.spend).toBe(0);
  });
});
