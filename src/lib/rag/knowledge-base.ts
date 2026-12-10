import { cosineSimilarity } from "./embeddings";
import type {
  IngestDocumentInput,
  KnowledgeQueryResult,
  KnowledgeSource,
  QueryKnowledgeInput,
} from "./schemas";

export type KnowledgeDocument = {
  id: string;
  tenantId: string;
  sourceId: string;
  title: string;
  text: string;
  url?: string;
  embedding: number[];
  /** The model that produced `embedding`. */
  embeddingModel: string;
  createdAt: string;
  updatedAt: string;
};

export type KnowledgeBase = {
  /** Ingesting a sourceId the Tenant already has replaces that document. */
  ingest: (
    tenantId: string,
    input: IngestDocumentInput,
  ) => Promise<KnowledgeDocument>;
  query: (
    tenantId: string,
    input: QueryKnowledgeInput,
  ) => Promise<KnowledgeQueryResult>;
};

/** What a query needs from a stored document, already limited to the query's Tenant and model. */
export type RankableDocument = {
  sourceId: string;
  title: string;
  url?: string;
  excerpt: string;
  embedding: number[];
};

const EXCERPT_LENGTH = 240;

export const excerptOf = (text: string): string =>
  text.slice(0, EXCERPT_LENGTH);

export const embeddingTextOf = (
  input: Pick<IngestDocumentInput, "title" | "text">,
): string => `${input.title}\n${input.text}`;

export const rankKnowledge = (
  queryEmbedding: number[],
  documents: readonly RankableDocument[],
  limit: number,
): KnowledgeQueryResult => {
  const sources: KnowledgeSource[] = documents
    // A vector of another length cannot be compared, even from the same model.
    .filter((doc) => doc.embedding.length === queryEmbedding.length)
    .map((doc) => ({
      sourceId: doc.sourceId,
      title: doc.title,
      url: doc.url,
      score: cosineSimilarity(queryEmbedding, doc.embedding),
      excerpt: doc.excerpt,
    }))
    .sort((a, b) => b.score - a.score)
    .slice(0, limit);

  const answer =
    sources.length === 0
      ? "No sources found for this query."
      : `Based on ${sources.length} source(s): ${sources
          .map((source) => source.title)
          .join("; ")}. ${sources[0]?.excerpt ?? ""}`;

  return { answer, sources };
};
