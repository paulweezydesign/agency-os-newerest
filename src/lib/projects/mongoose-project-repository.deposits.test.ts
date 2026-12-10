import { randomUUID } from "node:crypto";
import mongoose from "mongoose";
import { afterAll, beforeAll, describe } from "vitest";
import { createMongooseProjectRepository } from "./mongoose-project-repository";
import { getProjectModel } from "./project-model";
import { registerProjectDepositContract } from "./testing/project-deposit-contract";

const uri = process.env.MONGODB_TEST_URI;
// Explicit opt-in; never connect to a production or remote database from this suite.
const enabled =
  !!uri &&
  /^mongodb:\/\/(127\.0\.0\.1|localhost):\d+\/[^?]*test[^?]*(\?|$)/.test(uri);
const tenantId = `project-deposit-test-${randomUUID()}`;
const otherTenantId = `project-deposit-test-${randomUUID()}`;

describe.skipIf(!enabled)("Mongoose project repository Deposits (opt-in)", () => {
  beforeAll(async () => {
    await mongoose.connect(uri!);
    await getProjectModel().init();
  });
  afterAll(async () => {
    await getProjectModel().deleteMany({ tenantId: { $in: [tenantId, otherTenantId] } });
    await mongoose.disconnect();
  });

  registerProjectDepositContract(createMongooseProjectRepository, {
    tenantId,
    otherTenantId,
  });
});
