import { connectMongo } from "@/lib/db/mongodb";
import {
  notConfiguredError,
  readIntegration,
} from "@/lib/integrations/registry";
import type { KnowledgeBase } from "./knowledge-base";
import { createMongooseKnowledgeBase } from "./mongoose-knowledge-base";
import { createOpenAiEmbeddingClient } from "./openai-embedding-client";

const connect = async (): Promise<KnowledgeBase> => {
  const openai = readIntegration("openai");
  if (!openai.configured) {
    throw notConfiguredError("openai");
  }
  await connectMongo();
  return createMongooseKnowledgeBase(createOpenAiEmbeddingClient(openai.values));
};

/**
 * The knowledge base in MongoDB with OpenAI embeddings. Building it does no
 * I/O; each call checks OPENAI_API_KEY first and connects to MongoDB on first
 * use. Until the key is set every call fails with IntegrationNotConfiguredError
 * and nothing leaves AgencyOS.
 */
export const getKnowledgeBase = (): KnowledgeBase => ({
  ingest: async (tenantId, input) =>
    (await connect()).ingest(tenantId, input),
  query: async (tenantId, input) => (await connect()).query(tenantId, input),
});
