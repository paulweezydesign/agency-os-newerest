import { ensureModelIndexes } from "@/lib/db/ensure-model-indexes";
import type { EmbeddingClient } from "./embeddings";
import {
  embeddingTextOf,
  excerptOf,
  rankKnowledge,
  type KnowledgeBase,
  type KnowledgeDocument,
} from "./knowledge-base";
import {
  getKnowledgeDocumentModel,
  type KnowledgeDocumentRecord,
} from "./knowledge-document-model";
import {
  ingestDocumentInputSchema,
  queryKnowledgeInputSchema,
} from "./schemas";

/**
 * Ranking runs in the application, so one query reads at most this many
 * documents: the Tenant's most recently ingested ones from the query's model.
 * A 1,536-number vector is about 20 KB of BSON, so this is about 20 MB per
 * query. A larger knowledge base needs a vector index instead of this scan.
 */
export const MAX_DOCUMENTS_SCANNED = 1_000;

const toKnowledgeDocument = (
  doc: Omit<KnowledgeDocumentRecord, "url"> & { url?: string | null },
): KnowledgeDocument => ({
  id: doc._id.toString(),
  tenantId: doc.tenantId,
  sourceId: doc.sourceId,
  title: doc.title,
  text: doc.text,
  url: doc.url ?? undefined,
  embedding: doc.embedding,
  embeddingModel: doc.embeddingModel,
  createdAt: doc.createdAt.toISOString(),
  updatedAt: doc.updatedAt.toISOString(),
});

export const createMongooseKnowledgeBase = (
  embeddings: EmbeddingClient,
): KnowledgeBase => ({
  ingest: async (tenantId, input) => {
    const parsed = ingestDocumentInputSchema.parse(input);
    // Embed first: when OpenAI fails nothing is written and an earlier
    // version of the document stays as it was.
    const embedding = await embeddings.embed(embeddingTextOf(parsed));
    const model = getKnowledgeDocumentModel();
    // Without the unique index two concurrent ingests of one sourceId could
    // each insert a document, so wait for the index build first.
    await ensureModelIndexes(model);
    const fields = {
      title: parsed.title,
      text: parsed.text,
      excerpt: excerptOf(parsed.text),
      embedding,
      embeddingModel: embeddings.model,
    };
    // One upsert replaces the Tenant's document for this sourceId or inserts
    // it. The filter is equality on exactly the unique index's fields and the
    // update leaves them alone, so a concurrent upsert updates the inserted
    // document instead of failing or duplicating it.
    // https://www.mongodb.com/docs/manual/reference/method/db.collection.update/#upsert-with-duplicate-values
    // https://mongoosejs.com/docs/tutorials/findoneandupdate.html
    const doc = await model
      .findOneAndUpdate(
        { tenantId, sourceId: parsed.sourceId },
        // Mongoose drops undefined values from $set, so a missing url is unset.
        parsed.url === undefined
          ? { $set: fields, $unset: { url: 1 } }
          : { $set: { ...fields, url: parsed.url } },
        { upsert: true, returnDocument: "after", runValidators: true },
      )
      .lean()
      .exec();
    if (!doc) {
      throw new Error("MongoDB did not return the ingested knowledge document");
    }
    return toKnowledgeDocument(doc);
  },
  query: async (tenantId, input) => {
    const parsed = queryKnowledgeInputSchema.parse(input);
    const queryEmbedding = await embeddings.embed(parsed.query);
    // Only vectors from the query's model are comparable with it.
    // https://mongoosejs.com/docs/tutorials/lean.html
    const docs = await getKnowledgeDocumentModel()
      .find({ tenantId, embeddingModel: embeddings.model })
      .sort({ updatedAt: -1, _id: -1 })
      .limit(MAX_DOCUMENTS_SCANNED)
      .select({ sourceId: 1, title: 1, url: 1, excerpt: 1, embedding: 1 })
      .lean()
      .exec();
    return rankKnowledge(
      queryEmbedding,
      docs.map((doc) => ({
        sourceId: doc.sourceId,
        title: doc.title,
        url: doc.url ?? undefined,
        excerpt: doc.excerpt,
        embedding: doc.embedding,
      })),
      parsed.limit,
    );
  },
});
