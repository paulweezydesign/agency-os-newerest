import type { EmbeddingClient } from "./embeddings";

/**
 * Test-only. A deterministic bag-of-words embedding so knowledge base tests
 * need no network. Runtime code must never import this file.
 */

const tokenize = (text: string): string[] =>
  text
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((token) => token.length > 0);

export const createHashEmbeddingClient = (
  dimensions = 64,
  model = `test-hash-${dimensions}`,
): EmbeddingClient => ({
  model,
  embed: async (text) => {
    const vector = Array.from({ length: dimensions }, () => 0);
    for (const token of tokenize(text)) {
      let hash = 0;
      for (let i = 0; i < token.length; i += 1) {
        hash = (hash * 31 + token.charCodeAt(i)) >>> 0;
      }
      const index = hash % dimensions;
      vector[index] = (vector[index] ?? 0) + 1;
    }
    const norm = Math.sqrt(vector.reduce((sum, value) => sum + value * value, 0));
    if (norm === 0) {
      return vector;
    }
    return vector.map((value) => value / norm);
  },
});
