import { randomUUID } from "node:crypto";
import mongoose, { Schema } from "mongoose";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { ensureModelIndexes } from "./ensure-model-indexes";

const stubModel = (init: () => Promise<unknown>, createIndexes: () => Promise<void>) => ({
  init: vi.fn(init),
  createIndexes: vi.fn(createIndexes),
});

describe("ensureModelIndexes", () => {
  it("waits for init and builds nothing more when it succeeded", async () => {
    const model = stubModel(async () => undefined, async () => undefined);

    await ensureModelIndexes(model);

    expect(model.init).toHaveBeenCalledTimes(1);
    expect(model.createIndexes).not.toHaveBeenCalled();
  });

  it("builds the indexes again after init failed, and on every call until a build succeeds", async () => {
    const cached = Promise.reject(new Error("index build failed"));
    cached.catch(() => undefined);
    const createIndexes = vi
      .fn<() => Promise<void>>()
      .mockRejectedValueOnce(new Error("index build failed again"))
      .mockResolvedValue(undefined);
    const model = { init: () => cached, createIndexes };

    await expect(ensureModelIndexes(model)).rejects.toThrow("index build failed again");
    await ensureModelIndexes(model);
    await ensureModelIndexes(model);

    // The successful build is remembered; the stale init failure is not rethrown.
    expect(createIndexes).toHaveBeenCalledTimes(2);
  });

  it("shares one build between concurrent callers", async () => {
    const cached = Promise.reject(new Error("index build failed"));
    cached.catch(() => undefined);
    let finish = () => {};
    const createIndexes = vi.fn(
      () => new Promise<void>((resolve) => { finish = resolve; }),
    );
    const model = { init: () => cached, createIndexes };

    const both = Promise.all([ensureModelIndexes(model), ensureModelIndexes(model)]);
    await vi.waitFor(() => expect(createIndexes).toHaveBeenCalled());
    finish();
    await both;

    expect(createIndexes).toHaveBeenCalledTimes(1);
  });
});

const uri = process.env.MONGODB_TEST_URI;
// Explicit opt-in; never connect to a production or remote database from this suite.
const enabled =
  !!uri &&
  /^mongodb:\/\/(127\.0\.0\.1|localhost):\d+\/[^?]*test[^?]*(\?|$)/.test(uri);
// A collection of this run's own, removed afterwards.
const collection = `ensure_model_indexes_test_${randomUUID().replace(/-/g, "")}`;

describe.skipIf(!enabled)("ensureModelIndexes against MongoDB (opt-in)", () => {
  beforeAll(async () => {
    await mongoose.connect(uri!);
  });
  afterAll(async () => {
    await mongoose.connection.db?.dropCollection(collection).catch(() => undefined);
    mongoose.deleteModel(collection);
    await mongoose.disconnect();
  });

  it("retries an index build that failed once its cause is gone, in the same process", async () => {
    const native = mongoose.connection.collection(collection);
    // Same name as the schema's index, different options: the first build fails.
    await native.createIndex({ code: 1 }, { name: "code_1" });

    const schema = new Schema({ code: { type: String, required: true } });
    schema.index({ code: 1 }, { unique: true });
    const model = mongoose.model(collection, schema, collection);

    await expect(model.init()).rejects.toThrow();
    await expect(ensureModelIndexes(model)).rejects.toThrow();

    await native.dropIndex("code_1");
    // Mongoose still holds the first failure.
    await expect(model.init()).rejects.toThrow();
    await ensureModelIndexes(model);

    const unique = (await native.indexes()).find((index) => index.name === "code_1");
    expect(unique?.unique).toBe(true);
    await model.create({ code: "a" });
    await expect(model.create({ code: "a" })).rejects.toMatchObject({ code: 11000 });
  });
});
