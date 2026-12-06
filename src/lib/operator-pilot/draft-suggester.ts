import { OPENAI_AGENT_MODEL } from "@/lib/agent-runs/openai-bounded-generator";
import { pilotDraftAssistEnabled, type PilotEnv } from "./config";
import type { Route } from "./pilot";
import { PilotFault } from "./report";

/** Recorded with every suggestion so a change to the Nurture instructions is traceable. */
export const PROMPT_VERSION = "pilot-nurture-follow-up-v1";

/** Everything the model is given about a lead. The contact email is never included. */
export type SuggestionInput = { name: string; score: number; route: Route; reason: string };
export type DraftSuggester = {
  modelId: string;
  suggest(input: SuggestionInput, signal: AbortSignal): Promise<unknown>;
};
export class DraftSuggesterUnavailable extends PilotFault {
  override name = "DraftSuggesterUnavailable";
}

// The timeout races even an adapter that fails to honor AbortSignal.
export const withDeadline = async <T>(call: (signal: AbortSignal) => Promise<T>, ms = 30_000): Promise<T> => {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      Promise.resolve().then(() => call(controller.signal)),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          controller.abort();
          reject(new PilotFault("Model invocation deadline exceeded"));
        }, ms);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
};

/** Server composition only. Configuration never comes from an HTTP or model payload. */
export const createPilotDraftSuggester = async (env: PilotEnv = process.env): Promise<DraftSuggester> => {
  if (!pilotDraftAssistEnabled(env)) throw new DraftSuggesterUnavailable("AI draft suggestions are disabled");
  const apiKey = env.OPENAI_API_KEY?.trim();
  if (!apiKey) throw new DraftSuggesterUnavailable("OPENAI_API_KEY is required in the server environment");
  // Mastra's router honors OPENAI_BASE_URL. Never send this key to a custom host.
  if (env.OPENAI_BASE_URL?.trim() || process.env.OPENAI_BASE_URL?.trim()) {
    throw new DraftSuggesterUnavailable("Custom OpenAI endpoints are not supported for draft suggestions");
  }
  // Disabled or unconfigured instances never initialize the model runtime.
  const { createMastraDraftSuggester } = await import("./mastra-draft-suggester");
  return createMastraDraftSuggester(OPENAI_AGENT_MODEL, { id: OPENAI_AGENT_MODEL, apiKey }, {
    openai: { transport: "fetch", reasoningEffort: "low", store: false, serviceTier: "default" },
  });
};
