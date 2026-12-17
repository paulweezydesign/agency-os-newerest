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
const otherTenantId = `project-spend-test-${randomUUID()}`;

describe.skipIf(!enabled)("Mongoose project repository spend (opt-in)", () => {
  beforeAll(async () => {
    await mongoose.connect(uri!);
    await getProjectModel().init();
  });
  afterAll(async () => {
    await getProjectModel().deleteMany({ tenantId: { $in: [tenantId, otherTenantId] } });
    await mongoose.disconnect();
  });

  const setup = async () => {
    const repository = createMongooseProjectRepository();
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

  it("keeps every one of twenty spends added at once", async () => {
    const { repository, project } = await setup();

    await Promise.all(
      Array.from({ length: 20 }, () =>
        repository.addSpendByTenantAndId(tenantId, project.id, 1),
      ),
    );

    expect((await repository.getByTenantAndId(tenantId, project.id))?.spend).toBe(20);
  });

  it("subtracts a negative amount and returns the Project after the change", async () => {
    const { repository, project } = await setup();
    await repository.addSpendByTenantAndId(tenantId, project.id, 150);

    const updated = await repository.addSpendByTenantAndId(tenantId, project.id, -100);

    expect(updated).toMatchObject({ id: project.id, spend: 50 });
    expect((await repository.getByTenantAndId(tenantId, project.id))?.spend).toBe(50);
  });

  it("changes nothing and returns null for a Project in another tenant", async () => {
    const { repository, project } = await setup();

    expect(await repository.addSpendByTenantAndId(otherTenantId, project.id, 10)).toBeNull();
    expect((await repository.getByTenantAndId(tenantId, project.id))?.spend).toBe(0);
  });
});
