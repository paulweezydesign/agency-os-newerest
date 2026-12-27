import { mastraClient } from "@/lib/mastra-client";

export const CHAT_AGENT_ID = "chat";
export const CHAT_RESOURCE_ID = process.env.EXPO_PUBLIC_CHAT_RESOURCE_ID ?? "paul";
export const CHAT_FEEDBACK_DATASET = "Chat feedback";

export type ChatCitation = {
  id: string;
  documentId: string;
  documentTitle: string;
  pageNumber: number | null;
  chunkText: string;
};

export type ChatScores = {
  faithfulness?: number;
  contextRelevance?: number;
  answerRelevance?: number;
};

export type ChatMessage = {
  id: string;
  role: "user" | "assistant";
  text: string;
  createdAt?: string;
  citations: ChatCitation[];
  scores: ChatScores;
  replyTo?: string;
  error?: string;
  feedback?: "up" | "down";
  feedbackStatus?: "saving" | "saved" | "error";
};

export type ChatThread = {
  id: string;
  title: string;
  lastMessage: string;
  updatedAt: string;
};

type UnknownRecord = Record<string, unknown>;

export const asRecord = (value: unknown): UnknownRecord | null =>
  typeof value === "object" && value !== null ? (value as UnknownRecord) : null;

const firstString = (...values: unknown[]): string | undefined => {
  const match = values.find((value) => typeof value === "string" && value.trim().length > 0);
  return typeof match === "string" ? match : undefined;
};

const firstNumber = (...values: unknown[]): number | null => {
  const match = values.find((value) => typeof value === "number" && Number.isFinite(value));
  return typeof match === "number" ? match : null;
};

const dateString = (value: unknown, fallback = new Date(0).toISOString()): string => {
  if (value instanceof Date && !Number.isNaN(value.getTime())) return value.toISOString();
  if (typeof value === "string" && !Number.isNaN(Date.parse(value))) return new Date(value).toISOString();
  return fallback;
};

const messageParts = (message: UnknownRecord): unknown[] => {
  const content = asRecord(message.content);
  if (Array.isArray(message.parts)) return message.parts;
  if (Array.isArray(content?.parts)) return content.parts;
  return [];
};

export const getMessageText = (message: unknown): string => {
  const record = asRecord(message);
  if (!record) return "";
  const direct = firstString(record.text, typeof record.content === "string" ? record.content : undefined);
  if (direct) return direct;

  return messageParts(record)
    .map((part) => {
      if (typeof part === "string") return part;
      const partRecord = asRecord(part);
      return partRecord ? firstString(partRecord.text, partRecord.content) ?? "" : "";
    })
    .join("");
};

export const normalizeCitations = (value: unknown): ChatCitation[] => {
  const values = Array.isArray(value) ? value : value == null ? [] : [value];

  return values.flatMap((item, index) => {
    const citation = asRecord(item);
    if (!citation) return [];
    const document = asRecord(citation.document);
    const source = asRecord(citation.source);
    const documentId = firstString(citation.documentId, citation.docId, document?.id, source?.documentId) ?? "";
    const documentTitle =
      firstString(citation.documentTitle, citation.title, document?.title, source?.title) ?? "Untitled source";
    const chunkText =
      firstString(citation.chunkText, citation.text, citation.chunk, citation.content, source?.text) ?? "";
    const id = firstString(citation.id, citation.chunkId, source?.id) ?? `${documentId}-${index}`;

    return [
      {
        id,
        documentId,
        documentTitle,
        pageNumber: firstNumber(citation.pageNumber, citation.page, source?.pageNumber),
        chunkText,
      },
    ];
  });
};

export const normalizeScores = (value: unknown): ChatScores => {
  const scores: ChatScores = {};

  const addScore = (name: unknown, score: unknown) => {
    if (typeof score !== "number" || !Number.isFinite(score) || typeof name !== "string") return;
    const normalizedName = name.toLowerCase().replace(/[^a-z]/g, "");
    if (normalizedName === "faithfulness") scores.faithfulness = score;
    if (normalizedName === "contextrelevance") scores.contextRelevance = score;
    if (normalizedName === "answerrelevance" || normalizedName === "answerrelevancy") {
      scores.answerRelevance = score;
    }
  };

  if (Array.isArray(value)) {
    value.forEach((item) => {
      const score = asRecord(item);
      addScore(score?.scorerId ?? score?.name ?? score?.label, score?.score ?? score?.value);
    });
    return scores;
  }

  const record = asRecord(value);
  if (!record) return scores;
  if (record.score != null || record.value != null) {
    addScore(record.scorerId ?? record.name ?? record.label ?? record.type, record.score ?? record.value);
    return scores;
  }

  Object.entries(record).forEach(([name, score]) => {
    const nestedScore = asRecord(score);
    addScore(name, nestedScore ? nestedScore.score ?? nestedScore.value : score);
  });
  return scores;
};

export const normalizeChatMessage = (value: unknown, index = 0): ChatMessage | null => {
  const message = asRecord(value);
  if (!message || (message.role !== "user" && message.role !== "assistant")) return null;
  const metadata = asRecord(message.metadata);
  const annotations = Array.isArray(message.annotations) ? message.annotations : [];
  const citationAnnotation = asRecord(annotations.find((item) => asRecord(item)?.citations));
  const citationValue = message.citations ?? metadata?.citations ?? citationAnnotation?.citations;
  const citations = normalizeCitations(citationValue);
  const scoreAnnotation = asRecord(annotations.find((item) => asRecord(item)?.scores));
  const scores = normalizeScores(message.scores ?? metadata?.scores ?? scoreAnnotation?.scores);

  return {
    id: firstString(message.id, message.messageId) ?? `message-${index}`,
    role: message.role,
    text: getMessageText(message),
    createdAt: message.createdAt ? dateString(message.createdAt) : undefined,
    citations,
    scores,
  };
};

const responseMessages = (response: unknown): unknown[] => {
  const record = asRecord(response);
  if (Array.isArray(record?.uiMessages) && record.uiMessages.length > 0) return record.uiMessages;
  return Array.isArray(record?.messages) ? record.messages : [];
};

const normalizeThread = (value: unknown, lastMessage?: unknown): ChatThread | null => {
  const thread = asRecord(value);
  const id = firstString(thread?.id, thread?.threadId);
  if (!thread || !id) return null;
  const metadata = asRecord(thread.metadata);
  const lastMessageText = lastMessage ? getMessageText(lastMessage) : "";

  return {
    id,
    title: firstString(thread.title, metadata?.title) ?? "Untitled chat",
    lastMessage: lastMessageText || firstString(metadata?.lastMessage, metadata?.lastMessageSnippet) || "No messages yet",
    updatedAt: dateString(thread.updatedAt ?? thread.createdAt),
  };
};

const latestMessage = async (threadId: string) => {
  const response = await mastraClient.listThreadMessages(threadId, {
    agentId: CHAT_AGENT_ID,
    resourceId: CHAT_RESOURCE_ID,
    perPage: 1,
    orderBy: { field: "createdAt", direction: "DESC" },
  });
  return responseMessages(response)[0];
};

export const listChatThreads = async (): Promise<ChatThread[]> => {
  const response = await mastraClient.listMemoryThreads({
    agentId: CHAT_AGENT_ID,
    resourceId: CHAT_RESOURCE_ID,
    perPage: 50,
    orderBy: { field: "updatedAt", direction: "DESC" },
  });

  const threads = await Promise.all(
    response.threads.map(async (thread) => {
      const lastMessage = await latestMessage(thread.id).catch(() => undefined);
      return normalizeThread(thread, lastMessage);
    }),
  );

  return threads
    .filter((thread): thread is ChatThread => thread !== null)
    .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
};

export const loadChatThread = async (threadId: string) => {
  const [thread, response] = await Promise.all([
    mastraClient.getMemoryThread({ threadId, agentId: CHAT_AGENT_ID }).get(),
    mastraClient.listThreadMessages(threadId, {
      agentId: CHAT_AGENT_ID,
      resourceId: CHAT_RESOURCE_ID,
      perPage: 100,
      orderBy: { field: "createdAt", direction: "ASC" },
    }),
  ]);
  const rawMessages = responseMessages(response);

  return {
    thread: normalizeThread(thread, rawMessages.at(-1)),
    messages: rawMessages
      .map((message, index) => normalizeChatMessage(message, index))
      .filter((message): message is ChatMessage => message !== null),
  };
};

export const createChatThread = async (question: string): Promise<ChatThread> => {
  const title = question.length > 60 ? `${question.slice(0, 57)}…` : question;
  const response = await mastraClient.createMemoryThread({
    agentId: CHAT_AGENT_ID,
    resourceId: CHAT_RESOURCE_ID,
    title,
    metadata: { lastMessage: question },
  });
  const thread = normalizeThread(response);
  if (!thread) throw new Error("The agent server did not return a valid thread.");
  return { ...thread, title, lastMessage: question, updatedAt: new Date().toISOString() };
};

export const saveNegativeChatFeedback = async ({
  threadId,
  messageId,
  question,
  answer,
}: {
  threadId: string;
  messageId: string;
  question: string;
  answer: string;
}) => {
  const response = await mastraClient.listDatasets({ perPage: 100 });
  const existing = response.datasets.find(
    (dataset) => dataset.name.toLowerCase() === CHAT_FEEDBACK_DATASET.toLowerCase(),
  );
  const dataset =
    existing ??
    (await mastraClient.createDataset({
      name: CHAT_FEEDBACK_DATASET,
      description: "Questions and answers saved from thumbs-down chat feedback.",
      targetType: "agent",
      targetIds: [CHAT_AGENT_ID],
    }));

  await mastraClient.addDatasetItem({
    datasetId: dataset.id,
    externalId: messageId,
    input: { question, answer },
    metadata: { threadId, messageId, rating: "negative" },
  });
};

export const isNotFoundError = (error: unknown) =>
  asRecord(error)?.status === 404 || (error instanceof Error && /not found/i.test(error.message));

export const getErrorMessage = (error: unknown, fallback: string) =>
  error instanceof Error && error.message.trim() ? error.message : fallback;
