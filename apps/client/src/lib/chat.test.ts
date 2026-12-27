import { describe, expect, it } from "vitest";

import { normalizeChatMessage, normalizeCitations, normalizeScores } from "./chat";

describe("Chat data normalization", () => {
  it("normalizes persisted message parts and metadata", () => {
    expect(
      normalizeChatMessage({
        id: "assistant-1",
        role: "assistant",
        parts: [{ type: "text", text: "A cited " }, { type: "text", text: "answer." }],
        annotations: [
          { citations: [{ id: "chunk-1", title: "Brief", chunkText: "Source text" }] },
          { scores: { faithfulness: 0.91 } },
        ],
      }),
    ).toMatchObject({
      id: "assistant-1",
      role: "assistant",
      text: "A cited answer.",
      citations: [{ id: "chunk-1", documentTitle: "Brief", chunkText: "Source text" }],
      scores: { faithfulness: 0.91 },
    });
  });

  it("keeps only the three live answer scores", () => {
    expect(
      normalizeScores([
        { scorerId: "faithfulness", score: 0.9 },
        { scorerId: "context-relevance", score: 0.8 },
        { scorerId: "answer-relevancy", score: 0.95 },
        { scorerId: "latency", score: 120 },
      ]),
    ).toEqual({ faithfulness: 0.9, contextRelevance: 0.8, answerRelevance: 0.95 });
  });

  it("accepts a single citation object", () => {
    expect(normalizeCitations({ documentId: "doc-1", title: "Roadmap", page: 2, content: "Milestone details" })).toEqual([
      {
        id: "doc-1-0",
        documentId: "doc-1",
        documentTitle: "Roadmap",
        pageNumber: 2,
        chunkText: "Milestone details",
      },
    ]);
  });
});
