import { asRecord, normalizeCitations, normalizeScores } from "@/lib/chat";
import type { ChatCitation, ChatScores } from "@/lib/chat";

export type ChatStreamEvent = {
  text?: string;
  citations?: ChatCitation[];
  scores?: ChatScores;
  error?: string;
};

const firstString = (...values: unknown[]) => {
  const value = values.find((item) => typeof item === "string");
  return typeof value === "string" ? value : undefined;
};

export const parseChatStreamChunk = (chunk: unknown): ChatStreamEvent => {
  const root = asRecord(chunk);
  if (!root) return {};
  const payload = asRecord(root.payload) ?? root;
  const type = firstString(root.type, payload.type) ?? "";
  const metadata = asRecord(payload.metadata) ?? asRecord(root.metadata);
  const message = asRecord(payload.message);
  const messageMetadata = asRecord(message?.metadata);
  const event: ChatStreamEvent = {};

  if (type === "text-delta" || type === "text" || type === "content-delta") {
    event.text = firstString(payload.delta, payload.text, root.delta, root.text);
  }

  const citations =
    payload.citations ??
    payload.citation ??
    root.citations ??
    metadata?.citations ??
    message?.citations ??
    messageMetadata?.citations;
  if (citations != null) event.citations = normalizeCitations(citations);

  const scores =
    payload.scores ??
    root.scores ??
    metadata?.scores ??
    message?.scores ??
    messageMetadata?.scores ??
    (type === "score" || type === "scores" ? payload : undefined);
  if (scores != null) event.scores = normalizeScores(scores);

  if (type === "error") {
    const error = asRecord(payload.error);
    event.error =
      firstString(payload.error, payload.message, error?.message, root.error) ?? "The answer could not be generated.";
  }

  return event;
};

export const createChatSseParser = (onEvent: (event: ChatStreamEvent) => void) => {
  let buffer = "";

  const consume = (rawEvent: string) => {
    const data = rawEvent
      .split(/\r?\n/)
      .filter((line) => line.startsWith("data:"))
      .map((line) => line.slice(5).trimStart())
      .join("\n");
    if (!data || data === "[DONE]") return;
    onEvent(parseChatStreamChunk(JSON.parse(data)));
  };

  return {
    push(text: string) {
      buffer += text;
      let separator = buffer.match(/\r?\n\r?\n/);
      while (separator?.index != null) {
        const rawEvent = buffer.slice(0, separator.index);
        buffer = buffer.slice(separator.index + separator[0].length);
        consume(rawEvent);
        separator = buffer.match(/\r?\n\r?\n/);
      }
    },
    end() {
      if (buffer.trim()) consume(buffer);
      buffer = "";
    },
  };
};
