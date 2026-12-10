import mongoose, { Schema, type InferSchemaType, type Model } from "mongoose";

const knowledgeDocumentSchema = new Schema(
  {
    tenantId: { type: String, required: true },
    sourceId: { type: String, required: true },
    title: { type: String, required: true },
    text: { type: String, required: true },
    // Stored so a query reads a short excerpt instead of every full text.
    excerpt: { type: String, required: true },
    url: { type: String, required: false },
    // Without `default: undefined` an array defaults to [] and required never fails.
    // https://mongoosejs.com/docs/schematypes.html#arrays
    embedding: { type: [Number], default: undefined, required: true },
    embeddingModel: { type: String, required: true },
  },
  {
    timestamps: { createdAt: true, updatedAt: true },
  },
);

// One document per Tenant and sourceId. The ingest upsert relies on this index
// so two concurrent ingests of one source update a single document.
knowledgeDocumentSchema.index({ tenantId: 1, sourceId: 1 }, { unique: true });
// Serves a query: the Tenant's documents from one model, most recent first.
knowledgeDocumentSchema.index({
  tenantId: 1,
  embeddingModel: 1,
  updatedAt: -1,
  _id: -1,
});

export type KnowledgeDocumentRecord = InferSchemaType<
  typeof knowledgeDocumentSchema
> & {
  _id: mongoose.Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
};

type KnowledgeDocumentModel = Model<KnowledgeDocumentRecord>;

const modelName = "KnowledgeDocument";

export const getKnowledgeDocumentModel = (): KnowledgeDocumentModel => {
  const existing = mongoose.models[modelName] as
    | KnowledgeDocumentModel
    | undefined;
  return (
    existing ??
    mongoose.model<KnowledgeDocumentRecord>(
      modelName,
      knowledgeDocumentSchema,
    )
  );
};
