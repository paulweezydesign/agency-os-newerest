import { randomUUID } from "node:crypto";
import mongoose from "mongoose";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { embeddingTextOf } from "./knowledge-base";
import { getKnowledgeDocumentModel } from "./knowledge-document-model";
import {
  createMongooseKnowledgeBase,
  MAX_DOCUMENTS_SCANNED,
} from "./mongoose-knowledge-base";
import {
  createTableEmbeddingClient,
  registerKnowledgeBaseContract,
} from "./testing/knowledge-base-contract";

const uri = process.env.MONGODB_TEST_URI;
// Explicit opt-in; never connect to a production or remote database from this suite.
const enabled =
  !!uri &&
  /^mongodb:\/\/(127\.0\.0\.1|localhost):\d+\/[^?]*test[^?]*(\?|$)/.test(uri);
// A UUID holds only hex digits and dashes, so the prefix is safe in a regex.
const tenantPrefix = `knowledge-test-${randomUUID()}`;
const newTenantId = () => `${tenantPrefix}-${randomUUID()}`;

describe.skipIf(!enabled)("Mongoose knowledge base (opt-in)", () => {
  beforeAll(async () => {
    await mongoose.connect(uri!);
    await getKnowledgeDocumentModel().init();
  });
  afterAll(async () => {
    await getKnowledgeDocumentModel().deleteMany({
      tenantId: { $regex: `^${tenantPrefix}` },
    });
    await mongoose.disconnect();
  });

  registerKnowledgeBaseContract(createMongooseKnowledgeBase, { newTenantId });

  it("stores the excerpt and the model beside the embedding", async () => {
    const tenantId = newTenantId();
    const input = {
      sourceId: "source-1",
      title: "Long note",
      text: "y".repeat(500),
    };
    const kb = createMongooseKnowledgeBase(
      createTableEmbeddingClient(
        "test-model-a",
        new Map([[embeddingTextOf(input), [1, 0]]]),
      ),
    );

    await kb.ingest(tenantId, input);

    const stored = await getKnowledgeDocumentModel()
      .findOne({ tenantId, sourceId: "source-1" })
      .lean()
      .exec();
    expect(stored).toMatchObject({
      excerpt: "y".repeat(240),
      embedding: [1, 0],
      embeddingModel: "test-model-a",
    });
    expect(stored).not.toHaveProperty("url");
  });

  it("ranks only the most recently ingested documents of the model", async () => {
    const tenantId = newTenantId();
    const oldest = new Date("2026-01-01T00:00:00.000Z");
    const recent = new Date("2026-06-01T00:00:00.000Z");
    const row = (sourceId: string, embedding: number[], at: Date) => ({
      tenantId,
      sourceId,
      title: sourceId,
      text: sourceId,
      excerpt: sourceId,
      embedding,
      embeddingModel: "test-model-a",
      createdAt: at,
      updatedAt: at,
    });
    // Written through the driver so the timestamps are the ones given here.
    // https://mongoosejs.com/docs/api/model.html#Model.prototype.collection
    await getKnowledgeDocumentModel().collection.insertMany([
      row("best-but-oldest", [1, 0], oldest),
      ...Array.from({ length: MAX_DOCUMENTS_SCANNED }, (_, index) =>
        row(`recent-${index}`, [0, 1], recent),
      ),
    ]);
    const kb = createMongooseKnowledgeBase(
      createTableEmbeddingClient(
        "test-model-a",
        new Map([["question", [1, 0]]]),
      ),
    );

    const result = await kb.query(tenantId, { query: "question", limit: 1 });

    expect(result.sources[0]?.sourceId).toMatch(/^recent-/);
  });
});
