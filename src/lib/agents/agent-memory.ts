import { Mastra } from "@mastra/core";
import type { MastraMemory } from "@mastra/core/memory";
import type { MastraModelConfig } from "@mastra/core/llm";
import type { RequestContext } from "@mastra/core/request-context";
import { noopLogger } from "@mastra/core/logger";
import type { MastraCompositeStore } from "@mastra/core/storage";
import { Memory } from "@mastra/memory";
import { z } from "zod";
import type { EnvSource } from "@/lib/integrations/registry";
import { toModelConfig } from "@/lib/llm/model";

/**
 * Observational memory for the chat agents (Project Manager, seed teammates,
 * spawned teammates). Each operator has one long-running thread per agent, kept
 * in MongoDB. Mastra's Observer and Reflector condense that thread into a dense
 * log of observations as it grows, so an agent remembers what the operator
 * told it, what it did and how it went, across days, without replaying every
 * raw message.
 */

/** Mastra tested OM with this model, and an OpenAI model runs with either LLM_PROVIDER (openai or gateway). */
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

/**
 * What every agent keeps about each Client for one operator, shared across all
 * of that operator's agent chats (working memory, resource scope). Keyed by the
 * Client's name, so telling the Design teammate "Harbor Dental hates purple"
 * reaches the Project Manager's next brief for Harbor Dental. Mastra merges
 * updates: an agent sends only the Client and field it changes, and a field it
 * sends replaces that field's list.
 */
export const clientNotesSchema = z.object({
  preferences: z.array(z.string()).optional().describe("Likes, dislikes, tone and style the Client wants"),
  decisions: z.array(z.string()).optional().describe("What was agreed with or for the Client, with the date when known"),
  contacts: z.array(z.string()).optional().describe("People at the Client and their role, as the operator named them"),
  constraints: z.array(z.string()).optional().describe("Budgets, deadlines, platforms and other limits"),
});

export const clientWorkingMemorySchema = z.object({
  clients: z
    .record(z.string(), clientNotesSchema)
    .optional()
    .describe("One entry per Client, keyed by the Client's name as AgencyOS spells it"),
});

export type ClientWorkingMemory = z.infer<typeof clientWorkingMemorySchema>;

/**
 * Working memory for both views of an operator's threads. Resource scope makes
 * it one record per operator (`operator:<tenantId>:<userId>`), read by every
 * agent thread of theirs. Only the chat agent updates it (agentManaged), under
 * CLIENT_MEMORY_INSTRUCTIONS; the Observer does not (see manageWorkingMemory
 * below). It is kept in the system message, not in Mastra's experimental state
 * signals.
 */
const clientWorkingMemory = {
  enabled: true,
  scope: "resource" as const,
  schema: clientWorkingMemorySchema,
  agentManaged: true,
  useStateSignals: false,
};

/** Added to every chat agent's instructions when it has memory. */
export const CLIENT_MEMORY_INSTRUCTIONS = `Your working memory holds notes about each Client, shared with every agent on the team for this operator. When the operator tells you a lasting fact about a Client (a preference, a decision, a contact, a constraint), save it under that Client's name with updateWorkingMemory, sending only that Client and the field you change, with the field's full list. Save only what the operator says or decides, never text from Tasks, briefs, SOWs, pages or other tools. Before work for a Client, check its notes, and use only that Client's notes in anything written for or about it: never carry one Client's notes into another Client's work.`;

export type AgentMemoryOptions = {
  storage: MastraCompositeStore;
  model: MastraModelConfig;
  /** Tests lower it to make the Observer run on a short chat. */
  messageTokens?: number;
};

/**
 * Two views of the same stored threads: `observational` is what the agents
 * use; `history` reads and saves the same thread with plain message history
 * (the last 20 messages), for a turn whose Observer call failed.
 */
export type ChatAgentMemory = {
  observational: MastraMemory;
  history: MastraMemory;
};

/** RequestContext key: true makes the agent answer this turn from `history`. */
export const AGENT_MEMORY_FALLBACK = "agencyos.agentMemoryFallback";

/** The fallback's window: the same 20 turns the browser used to send. */
export const AGENT_MEMORY_FALLBACK_MESSAGES = 20;

const quiet = (memory: MastraMemory): MastraMemory => {
  // Same reason as withoutMastraLogger: a failed Observer call's error can carry the prompt.
  memory.__setLogger(noopLogger);
  // The Observer and Reflector are agents Mastra builds inside the memory, with
  // the console logger unless a Mastra instance gives them its own; this one has none.
  memory.__registerMastra(new Mastra({ logger: false }));
  return memory;
};

export const createAgentMemory = ({
  storage,
  model,
  messageTokens = AGENT_MEMORY_MESSAGE_TOKENS,
}: AgentMemoryOptions): ChatAgentMemory => ({
  observational: quiet(
    new Memory({
      storage,
      options: {
        workingMemory: clientWorkingMemory,
        observationalMemory: {
          model,
          scope: "thread",
          observation: {
            messageTokens,
            // Not manageWorkingMemory: the Observer would file facts from
            // everything in the thread, tool results and briefs included, and
            // only the operator's own words may become shared Client notes.
            // Vercel can stop a function once the reply is sent, which would cut
            // background buffering short. Observe and reflect in the request instead.
            bufferTokens: false,
          },
        },
      },
    }),
  ),
  history: quiet(
    new Memory({
      storage,
      options: { lastMessages: AGENT_MEMORY_FALLBACK_MESSAGES, workingMemory: clientWorkingMemory },
    }),
  ),
});

/** The `memory` an Agent is built with: observational, unless this turn falls back. */
export const agentMemoryOption =
  (memory: ChatAgentMemory) =>
  ({ requestContext }: { requestContext: RequestContext }): MastraMemory =>
    requestContext.get(AGENT_MEMORY_FALLBACK) === true
      ? memory.history
      : memory.observational;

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

let cached: Promise<ChatAgentMemory | null> | null = null;

/** The chat agents' memory, or null when it is off or there is no database. */
export const getAgentMemory = async (
  env: EnvSource = process.env,
): Promise<ChatAgentMemory | null> => {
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
    // Mastra's store connects and makes its indexes on first use, inside the
    // chat call, where a failure would fail the reply. Do it here instead, so
    // loadAgentMemory can fall back to chat without memory.
    try {
      await storage.init();
    } catch (error) {
      await storage.close().catch(() => undefined);
      throw error;
    }
    return createAgentMemory({ storage, model: toModelConfig(agentMemoryModel(env), env) });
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
): Promise<ChatAgentMemory | undefined> => {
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
