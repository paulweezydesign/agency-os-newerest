import { Mastra } from "@mastra/core";
import { Agent } from "@mastra/core/agent";
import { Memory } from "@mastra/memory";
import { MongoDBStore } from "@mastra/mongodb";

import { init } from "../domain/store.js";
import { apiRoutes } from "./routes.js";

/**
 * The Mastra agent server for the knowledge base client.
 *
 * - Agents, memory and Mastra's own routes come from Mastra, under /api.
 * - The client's domain data comes from the custom routes at the root.
 * - MONGODB_URI turns on MongoDB persistence (domain records, memory, storage).
 * - OPENAI_API_KEY gives the chat agent its model; without it every other
 *   route still works, and chat answers with a clear error instead.
 */

const mongoUri = process.env.MONGODB_URI;
const dbName = process.env.MONGODB_DB_NAME ?? "rag_starter";
const port = Number(process.env.PORT ?? 4111);

const memoryStorage = mongoUri ? new MongoDBStore({ id: "rag-starter", uri: mongoUri, dbName }) : undefined;

export const chatAgent = new Agent({
  id: "chatAgent",
  name: "Chat agent",
  instructions: [
    "You are the agency's knowledge assistant.",
    "Answer questions about the agency's work from its documents and curated Knowledge pages.",
    "Prefer concrete, sourced answers over generic advice.",
    "When you do not know, say so instead of guessing.",
  ].join(" "),
  model: { id: "openai/gpt-5.2", apiKey: process.env.OPENAI_API_KEY },
  ...(memoryStorage ? { memory: new Memory({ storage: memoryStorage }) } : {}),
});

export const mastra = new Mastra({
  agents: { chatAgent },
  ...(mongoUri ? { storage: new MongoDBStore({ id: "rag-starter", uri: mongoUri, dbName }) } : {}),
  server: {
    port,
    apiRoutes,
    cors: { origin: "*" },
  },
});

await init();
