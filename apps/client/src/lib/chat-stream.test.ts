import { describe, expect, it } from "vitest";

import { createChatSseParser, parseChatStreamChunk } from "./chat-stream";

describe("Chat stream parsing", () => {
  it("reads fragmented Mastra text, citation, and score events", () => {
    const events: unknown[] = [];
    const parser = createChatSseParser((event) => events.push(event));

    parser.push('data: {"type":"text-delta","payload":{"delta":"Your "}}\n\n');
    parser.push('data: {"type":"text-delta","payload":{"delta":"answer"}}\n');
    parser.push('\ndata: {"type":"citation","payload":{"citation":{"chunkId":"chunk-1","documentId":"doc-1","documentTitle":"Agency handbook","pageNumber":4,"chunkText":"Use clear project briefs."}}}\n\n');
    parser.push('data: {"type":"score","payload":{"scorerId":"faithfulness","score":0.94}}\n\n');
    parser.push("data: [DONE]\n\n");
    parser.end();

    expect(events).toEqual([
      { text: "Your " },
      { text: "answer" },
      {
        citations: [
          {
            id: "chunk-1",
            documentId: "doc-1",
            documentTitle: "Agency handbook",
            pageNumber: 4,
            chunkText: "Use clear project briefs.",
          },
        ],
      },
      { scores: { faithfulness: 0.94 } },
    ]);
  });

  it("reads citations and sampled scores from final message metadata", () => {
    expect(
      parseChatStreamChunk({
        type: "finish",
        payload: {
          message: {
            metadata: {
              citations: [{ id: "chunk-2", title: "Research notes", text: "A sourced passage." }],
              scores: { contextRelevance: 0.88, answerRelevancy: 0.97 },
            },
          },
        },
      }),
    ).toEqual({
      citations: [
        {
          id: "chunk-2",
          documentId: "",
          documentTitle: "Research notes",
          pageNumber: null,
          chunkText: "A sourced passage.",
        },
      ],
      scores: { contextRelevance: 0.88, answerRelevance: 0.97 },
    });
  });

  it("surfaces agent errors", () => {
    expect(parseChatStreamChunk({ type: "error", payload: { error: { message: "Model unavailable" } } })).toEqual({
      error: "Model unavailable",
    });
  });
});
