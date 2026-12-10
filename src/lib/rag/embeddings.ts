import {
  IntegrationError,
  type IntegrationErrorDetails,
} from "@/lib/integrations/errors";

export type EmbeddingClient = {
  /** The model id stored with every vector, so vectors from different models are never compared. */
  model: string;
  embed: (text: string) => Promise<number[]>;
};

export class EmbeddingClientError extends IntegrationError {
  constructor(message: string, details: IntegrationErrorDetails = {}) {
    super("openai", message, details);
    this.name = "EmbeddingClientError";
  }
}

/** Cosine of the angle between two vectors of the same length; 0 when either has no length. */
export const cosineSimilarity = (a: number[], b: number[]): number => {
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i += 1) {
    const x = a[i] ?? 0;
    const y = b[i] ?? 0;
    dot += x * y;
    normA += x * x;
    normB += y * y;
  }
  return normA === 0 || normB === 0 ? 0 : dot / Math.sqrt(normA * normB);
};
