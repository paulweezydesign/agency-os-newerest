import { MastraClient } from "@mastra/client-js";

const DEFAULT_AGENT_URL = "http://localhost:4111";

export const AGENT_URL = process.env.EXPO_PUBLIC_AGENT_URL ?? DEFAULT_AGENT_URL;

/** The only way the app reaches data: every call goes through the agent server. */
export const mastraClient = new MastraClient({
  baseUrl: AGENT_URL,
});
