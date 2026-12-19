import { gateway } from "@ai-sdk/gateway";
import type { MastraModelConfig } from "@mastra/core/llm";
import type { EnvSource } from "@/lib/integrations/registry";

/**
 * Where agent model calls go. "openai" is how AgencyOS has always run: Mastra
 * sends the call to OpenAI with OPENAI_API_KEY. "gateway" sends it through
 * Vercel AI Gateway, which signs in with the deployment's OIDC token on
 * Vercel and with AI_GATEWAY_API_KEY elsewhere. Gateway use is billed by
 * Vercel, so it stays off until LLM_PROVIDER=gateway is set.
 */
export type LlmProvider = "openai" | "gateway";

export const DEFAULT_MODEL_ID = "openai/gpt-4o-mini";

const read = (env: EnvSource, name: string): string | undefined => {
  const value = env[name]?.trim();
  return value ? value : undefined;
};

export const readLlmProvider = (env: EnvSource = process.env): LlmProvider =>
  read(env, "LLM_PROVIDER")?.toLowerCase() === "gateway" ? "gateway" : "openai";

/** MASTRA_MODEL_PROJECT_MANAGER for the "project-manager" agent, and so on. */
const agentModelVariable = (agent: string) =>
  `MASTRA_MODEL_${agent.toUpperCase().replace(/[^A-Z0-9]+/g, "_")}`;

/**
 * The model id for an agent, as provider/model: the agent's own
 * MASTRA_MODEL_<AGENT> when set, then MASTRA_MODEL, then gpt-4o-mini. The same
 * ids work for both providers.
 */
export const resolveModelId = (agent?: string, env: EnvSource = process.env): string =>
  (agent ? read(env, agentModelVariable(agent)) : undefined) ?? read(env, "MASTRA_MODEL") ?? DEFAULT_MODEL_ID;

/**
 * Whether the gateway can sign in: with AI_GATEWAY_API_KEY, or with the OIDC
 * token Vercel gives a deployment at run time.
 */
export const isGatewayReachable = (env: EnvSource = process.env): boolean =>
  Boolean(read(env, "AI_GATEWAY_API_KEY") ?? read(env, "VERCEL_OIDC_TOKEN") ?? (read(env, "VERCEL") === "1" ? "1" : undefined));

/** A model id as Mastra takes it, sent through the gateway when LLM_PROVIDER=gateway. */
export const toModelConfig = (modelId: string, env: EnvSource = process.env): MastraModelConfig =>
  readLlmProvider(env) === "gateway" ? gateway(modelId) : modelId;

/** The model an agent runs on, for Mastra's Agent `model` option. */
export const getModel = (agent?: string, env: EnvSource = process.env): MastraModelConfig =>
  toModelConfig(resolveModelId(agent, env), env);
