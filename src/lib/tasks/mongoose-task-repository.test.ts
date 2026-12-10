import { randomUUID } from "node:crypto";
import mongoose from "mongoose";
import { afterAll, beforeAll, describe } from "vitest";
import { createMongooseTaskRepository } from "./mongoose-task-repository";
import { getTaskModel } from "./task-model";
import { registerTaskRepositoryContract } from "./testing/task-repository-contract";

const uri = process.env.MONGODB_TEST_URI;
// Explicit opt-in; never connect to a production or remote database from this suite.
const enabled =
  !!uri &&
  /^mongodb:\/\/(127\.0\.0\.1|localhost):\d+\/[^?]*test[^?]*(\?|$)/.test(uri);
const tenantPrefix = `task-repository-test-${randomUUID()}-`;

describe.skipIf(!enabled)("Mongoose Task repository (opt-in)", () => {
  beforeAll(async () => {
    await mongoose.connect(uri!);
    await getTaskModel().init();
  });
  afterAll(async () => {
    await getTaskModel().deleteMany({ tenantId: { $regex: `^${tenantPrefix}` } });
    await mongoose.disconnect();
  });

  registerTaskRepositoryContract(createMongooseTaskRepository, {
    tenantPrefix,
    missingId: new mongoose.Types.ObjectId().toString(),
  });
});
