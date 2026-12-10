import { randomUUID } from "node:crypto";
import mongoose from "mongoose";
import { afterAll, beforeAll, describe } from "vitest";
import { getDepositRequestModel } from "./deposit-request-model";
import { createMongooseDepositRequestRepository } from "./deposit-request-mongoose-repository";
import { registerDepositRequestRepositoryContract } from "./testing/deposit-request-repository-contract";

const uri = process.env.MONGODB_TEST_URI;
// Explicit opt-in; never connect to a production or remote database from this suite.
const enabled =
  !!uri &&
  /^mongodb:\/\/(127\.0\.0\.1|localhost):\d+\/[^?]*test[^?]*(\?|$)/.test(uri);
const tenantId = `deposit-request-test-${randomUUID()}`;
const otherTenantId = `deposit-request-test-${randomUUID()}`;

describe.skipIf(!enabled)("Mongoose Deposit request repository (opt-in)", () => {
  beforeAll(async () => {
    await mongoose.connect(uri!);
    await getDepositRequestModel().init();
  });
  afterAll(async () => {
    await getDepositRequestModel().deleteMany({
      tenantId: { $in: [tenantId, otherTenantId] },
    });
    await mongoose.disconnect();
  });

  registerDepositRequestRepositoryContract(createMongooseDepositRequestRepository, {
    tenantId,
    otherTenantId,
  });
});
