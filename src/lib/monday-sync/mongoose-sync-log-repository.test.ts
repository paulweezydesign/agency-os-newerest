import { randomUUID } from "node:crypto";
import mongoose from "mongoose";
import { afterAll, beforeAll, describe } from "vitest";
import { createMongooseSyncLogRepository } from "./mongoose-sync-log-repository";
import { getSyncLogModel } from "./sync-log-model";
import { registerSyncLogRepositoryContract } from "./testing/sync-log-repository-contract";

const uri = process.env.MONGODB_TEST_URI;
// Explicit opt-in; never connect to a production or remote database from this suite.
const enabled =
  !!uri &&
  /^mongodb:\/\/(127\.0\.0\.1|localhost):\d+\/[^?]*test[^?]*(\?|$)/.test(uri);
const tenantPrefix = `monday-sync-log-test-${randomUUID()}-`;

describe.skipIf(!enabled)("Mongoose Monday.com sync log repository (opt-in)", () => {
  beforeAll(async () => {
    await mongoose.connect(uri!);
    await getSyncLogModel().init();
  });
  afterAll(async () => {
    await getSyncLogModel().deleteMany({ tenantId: { $regex: `^${tenantPrefix}` } });
    await mongoose.disconnect();
  });

  registerSyncLogRepositoryContract(createMongooseSyncLogRepository, { tenantPrefix });
});
