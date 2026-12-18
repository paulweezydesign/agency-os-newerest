import { randomUUID } from "node:crypto";
import type {
  LanguageModelV2,
  LanguageModelV2CallOptions,
  LanguageModelV2StreamPart,
} from "@ai-sdk/provider";
import { RequestContext } from "@mastra/core/request-context";
import { MongoDBStore } from "@mastra/mongodb";
import { inspect } from "node:util";
import { APICallError } from "@ai-sdk/provider";
import { afterAll, describe, expect, it, vi } from "vitest";
import { createInMemoryAgentActionLogRepository } from "@/lib/agent-action-logs/agent-action-log-repository";
import { agentChatMemory, createAgentMemory } from "@/lib/agents/agent-memory";
import { handleTeammateChat } from "@/lib/agents/teammate-chat-api";
import type { AuthSession } from "@/lib/auth/session-context";
import { createTeammateAgent } from "@/mastra/agents/teammates";

const uri = process.env.MONGODB_TEST_URI;

const OBSERVATION = "Operator wants design reviews sent every Friday";

// Only Mastra's Observer prompt carries its priority-level guidelines.
const isObserverPrompt = (prompt: string) => prompt.includes("Use priority levels");

/** Answers as the Observer when Mastra's Observer prompt asks, and as the teammate otherwise. */
const standInModel = () => {
  const prompts: string[] = [];
  const reply = (options: LanguageModelV2CallOptions) => {
    const prompt = JSON.stringify(options.prompt);
    prompts.push(prompt);
    return isObserverPrompt(prompt)
      ? `<observations>\nDate: Dec 18, 2026\n* 🔴 (12:00) ${OBSERVATION}\n</observations>\n<current-task>\n- Primary: weekly design review\n</current-task>`
      : "Noted.";
  };
  const model: LanguageModelV2 = {
    specificationVersion: "v2",
    provider: "stand-in",
    modelId: "stand-in-model",
    supportedUrls: {},
    doGenerate: async (options) => ({
      content: [{ type: "text", text: reply(options) }],
      finishReason: "stop",
      usage: { inputTokens: 10, outputTokens: 10, totalTokens: 20 },
      warnings: [],
    }),
    doStream: async (options) => {
      const text = reply(options);
      return {
        stream: new ReadableStream<LanguageModelV2StreamPart>({
          start: (controller) => {
            controller.enqueue({ type: "stream-start", warnings: [] });
            controller.enqueue({ type: "text-start", id: "t" });
            controller.enqueue({ type: "text-delta", id: "t", delta: text });
            controller.enqueue({ type: "text-end", id: "t" });
            controller.enqueue({
              type: "finish",
              finishReason: "stop",
              usage: { inputTokens: 10, outputTokens: 10, totalTokens: 20 },
            });
            controller.close();
          },
        }),
      };
    },
  };
  return { model, prompts };
};

describe.skipIf(!uri)("agent observational memory on MongoDB", () => {
  const storage = uri
    ? new MongoDBStore({ id: "agent-memory-test", uri, dbName: new URL(uri).pathname.slice(1) || "agencyos_test" })
    : null;
  afterAll(async () => {
    await storage?.close();
  });

  it("keeps the chat, observes it, and shows the observations on the next turn", async () => {
    const { model, prompts } = standInModel();
    const memory = createAgentMemory({ storage: storage!, model, messageTokens: 50 });
    const agent = createTeammateAgent("design", {
      actionLogs: createInMemoryAgentActionLogRepository(),
      model,
      memory,
    });
    const scope = agentChatMemory({
      tenantId: `memory-${randomUUID()}`,
      userId: "operator-1",
      agentName: "design",
    });
    const requestContext = new RequestContext();

    await agent.generate(
      "Please send me design reviews every Friday. I review them over the weekend, so send the full set with screenshots of every page.",
      { requestContext, memory: scope },
    );
    await agent.generate("Thanks, and keep the copy short.", {
      requestContext,
      memory: scope,
    });
    await agent.generate("What's your plan for this week?", {
      requestContext,
      memory: scope,
    });

    const stored = await memory.observational.recall({ threadId: scope.thread, resourceId: scope.resource });
    expect(stored.messages.length).toBeGreaterThan(0);

    const record = await (await storage!.getStore("memory"))!.getObservationalMemory(
      scope.thread,
      scope.resource,
    );
    expect(record?.activeObservations).toContain(OBSERVATION);

    // The last answer was written with the observations in front of the teammate.
    const agentPrompts = prompts.filter((prompt) => !isObserverPrompt(prompt));
    expect(prompts.length - agentPrompts.length).toBeGreaterThan(0);
    expect(agentPrompts).toHaveLength(3);
    expect(agentPrompts.at(-1)).toContain(OBSERVATION);
  }, 60_000);
  it("keeps chat answering from recent messages, and prints nothing of the error, when the Observer's model call fails", async () => {
    const MARKER = "observer-marker-5c1d";
    const refuse = async (): Promise<never> => {
      throw new APICallError({
        message: `Incorrect API key provided: ${MARKER}`,
        url: `https://${MARKER}.example.invalid/v1/chat/completions`,
        requestBodyValues: { model: MARKER },
        statusCode: 401,
        responseBody: JSON.stringify({ error: { message: MARKER } }),
      });
    };
    const observer: LanguageModelV2 = {
      specificationVersion: "v2",
      provider: "stand-in",
      modelId: "observer",
      supportedUrls: {},
      doGenerate: refuse,
      doStream: refuse,
    };
    const { model, prompts } = standInModel();
    const memory = createAgentMemory({ storage: storage!, model: observer, messageTokens: 50 });
    const agent = createTeammateAgent("design", {
      actionLogs: createInMemoryAgentActionLogRepository(),
      model,
      memory,
    });
    const session: AuthSession = {
      user: { id: `operator-${randomUUID()}`, role: "agent-operator", tenantId: "tenant-memory" },
    };
    const send = async (message: string, stream: boolean) => {
      const result = await handleTeammateChat({ session, body: { message, stream }, agent, agentName: "design" });
      if (!result.stream) return result.status === 200 ? result.body.message : `status ${result.status}`;
      return new Response(result.stream).text();
    };

    const printed: string[] = [];
    const capture = (...args: unknown[]) => {
      printed.push(args.map((arg) => (typeof arg === "string" ? arg : inspect(arg, { depth: 6 }))).join(" "));
    };
    const spies = (["log", "info", "warn", "error", "debug"] as const).map((level) =>
      vi.spyOn(console, level).mockImplementation(capture),
    );
    const replies: string[] = [];
    try {
      replies.push(await send("Please send me design reviews every Friday with screenshots of every page in the set.", false));
      replies.push(await send("Keep the copy short.", true));
      replies.push(await send("What's your plan?", false));
    } finally {
      spies.forEach((spy) => spy.mockRestore());
    }

    expect(replies).toEqual(["Noted.", "Noted.", "Noted."]);
    expect(printed).toContain("[agents] design memory observation failed; answered from recent messages");
    expect(printed.join("\n")).not.toContain(MARKER);
    // The fallback still answers from the stored thread: the first message is in the last prompt.
    expect(prompts.at(-1)).toContain("design reviews every Friday");
  }, 60_000);
});
