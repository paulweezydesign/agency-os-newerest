import { randomUUID } from "node:crypto";
import type {
  LanguageModelV2,
  LanguageModelV2CallOptions,
  LanguageModelV2StreamPart,
} from "@ai-sdk/provider";
import { RequestContext } from "@mastra/core/request-context";
import { MongoDBStore } from "@mastra/mongodb";
import { afterAll, describe, expect, it } from "vitest";
import { createInMemoryAgentActionLogRepository } from "@/lib/agent-action-logs/agent-action-log-repository";
import { agentChatMemory, createAgentMemory } from "@/lib/agents/agent-memory";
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

    const stored = await memory.recall({ threadId: scope.thread, resourceId: scope.resource });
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
});
