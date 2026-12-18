import type { MastraMemory } from "@mastra/core/memory";
import type { MastraModelConfig } from "@mastra/core/llm";
import { noopLogger } from "@mastra/core/logger";
import type { MastraCompositeStore } from "@mastra/core/storage";
import { Memory } from "@mastra/memory";
import type { EnvSource } from "@/lib/integrations/registry";

/**
 * Observational memory for the chat agents (Project Manager, seed teammates,
 * spawned teammates). Each operator has one long-running thread per agent, kept
 * in MongoDB. Mastra's Observer and Reflector condense that thread into a dense
 * log of observations as it grows, so an agent remembers what the operator
 * told it, what it did and how it went, across days, without replaying every
 * raw message.
 */

/** OpenAI is the one model provider the beta has a key for; Mastra tested OM with this model. */
export const AGENT_MEMORY_DEFAULT_MODEL = "openai/gpt-5-mini";

/**
 * Unobserved message tokens before the Observer runs. Mastra's default is
 * 30,000; chats with tool results reach 20,000 within a working session, so
 * the agents start learning sooner.
 */
export const AGENT_MEMORY_MESSAGE_TOKENS = 20_000;

/** "off" turns memory off; the browser's history is then sent with each message, as before. */
export const isAgentMemoryEnabled = (env: EnvSource = process.env): boolean =>
  env.AGENCYOS_AGENT_MEMORY?.trim().toLowerCase() !== "off" &&
  Boolean(env.MONGODB_URI?.trim());

export const agentMemoryModel = (env: EnvSource = process.env): string =>
  env.AGENCYOS_AGENT_MEMORY_MODEL?.trim() || AGENT_MEMORY_DEFAULT_MODEL;

export type AgentMemoryOptions = {
  storage: MastraCompositeStore;
  model: MastraModelConfig;
  /** Tests lower it to make the Observer run on a short chat. */
  messageTokens?: number;
};

export const createAgentMemory = ({
  storage,
  model,
  messageTokens = AGENT_MEMORY_MESSAGE_TOKENS,
}: AgentMemoryOptions): MastraMemory => {
  const memory = new Memory({
    storage,
    options: {
      observationalMemory: {
        model,
        scope: "thread",
        observation: {
          messageTokens,
          // Vercel can stop a function once the reply is sent, which would cut
          // background buffering short. Observe and reflect in the request instead.
          bufferTokens: false,
        },
      },
    },
  });
  // Same reason as withoutMastraLogger: a failed Observer call's error can carry the prompt.
  memory.__setLogger(noopLogger);
  return memory;
};

/** Where an operator's chat with one agent is stored. */
export const agentChatMemory = ({
  tenantId,
  userId,
  agentName,
}: {
  tenantId: string;
  userId: string;
  agentName: string;
}): { resource: string; thread: string } => ({
  resource: `operator:${tenantId}:${userId}`,
  thread: `agent-chat:${tenantId}:${userId}:${agentName}`,
});

let cached: Promise<MastraMemory | null> | null = null;

/** The chat agents' memory, or null when it is off or there is no database. */
export const getAgentMemory = async (
  env: EnvSource = process.env,
): Promise<MastraMemory | null> => {
  if (!isAgentMemoryEnabled(env)) {
    return null;
  }
  cached ??= (async () => {
    const { MongoDBStore } = await import("@mastra/mongodb");
    const { default: mongoose } = await import("mongoose");
    const { connectMongo } = await import("@/lib/db/mongodb");
    await connectMongo();
    const storage = new MongoDBStore({
      id: "agencyos-agent-memory",
      uri: env.MONGODB_URI!.trim(),
      dbName: mongoose.connection.db!.databaseName,
    });
    return createAgentMemory({ storage, model: agentMemoryModel(env) });
  })().catch((error: unknown) => {
    cached = null;
    throw error;
  });
  return cached;
};

/**
 * getAgentMemory for the chat agent factories: when the memory store cannot
 * be reached, the agent still answers, without memory, as it did before.
 */
export const loadAgentMemory = async (
  env: EnvSource = process.env,
): Promise<MastraMemory | undefined> => {
  try {
    return (await getAgentMemory(env)) ?? undefined;
  } catch (error) {
    const kind =
      error instanceof Error && /^[A-Za-z_$][A-Za-z0-9_$]{0,59}$/.test(error.name)
        ? error.name
        : "unknown error";
    console.error(`[agents] agent memory unavailable: ${kind}`);
    return undefined;
  }
};
