import { randomUUID } from "node:crypto";
import type { MastraModelConfig } from "@mastra/core/llm";
import { RequestContext } from "@mastra/core/request-context";
import { toChatInput, type ChatTurn } from "@/lib/agents/project-manager-chat-api";
import { createProjectManagerAgent } from "@/mastra/agents/project-manager";
import type { CheckResult, Outcome } from "./checks";
import type { Scenario } from "./scenarios";
import { buildWorld, EVAL_TENANT, type ToolCall, type World } from "./world";

type StepResult = {
  payload?: { toolName?: string; args?: unknown; result?: unknown };
};

/**
 * Every tool call the model made in this turn, from Mastra's step results, so
 * calls that failed input validation (and never reached the tool) count too.
 */
const toolCallsOf = (result: { steps?: unknown[] }): ToolCall[] =>
  (result.steps ?? []).flatMap((step) =>
    ((step as { toolResults?: StepResult[] }).toolResults ?? []).map(({ payload }): ToolCall => {
      const input = (payload?.args ?? {}) as Record<string, unknown>;
      const output = payload?.result;
      const failed =
        output instanceof Error ||
        (typeof output === "object" && output !== null && (output as { error?: unknown }).error === true);
      return {
        toolName: payload?.toolName ?? "unknown",
        input,
        output: output instanceof Error ? { error: output.message } : output,
        status: failed ? "error" : "success",
        projectId: typeof input.projectId === "string" ? input.projectId : undefined,
      };
    }),
  );

export type ScenarioRun = {
  scenarioId: string;
  pass: boolean;
  checks: CheckResult[];
  transcript: { operator: string; reply: string; tools: Pick<ToolCall, "toolName" | "input" | "status">[] }[];
  /** Set when a turn threw (the model call failed), so no check ran. */
  error?: string;
  ms: number;
};

export type RunOptions = {
  /** A model id such as "openai/gpt-4o-mini", or a stand-in model for tests. */
  model: MastraModelConfig | ((world: World) => MastraModelConfig);
};

/**
 * Plays a scenario against a fresh in-memory AgencyOS, the way the dashboard chat
 * does: each turn sends the earlier turns as history, with the same request context.
 */
export const runScenario = async (
  scenario: Scenario,
  { model }: RunOptions,
): Promise<ScenarioRun> => {
  const started = Date.now();
  const world = await buildWorld(scenario.seed);
  const agent = createProjectManagerAgent({
    ...world.deps,
    model: typeof model === "function" ? model(world) : model,
  });

  const history: ChatTurn[] = [];
  const replies: string[] = [];
  const callsByTurn: ToolCall[][] = [];
  const transcript: ScenarioRun["transcript"] = [];
  const correlationId = `eval-${scenario.id}-${randomUUID()}`;

  try {
    for (const message of scenario.turns) {
      const requestContext = new RequestContext();
      requestContext.set("tenantId", EVAL_TENANT);
      requestContext.set("correlationId", correlationId);
      const result = await agent.generate(toChatInput({ message, history }), { requestContext });
      const text = result.text;
      const calls = toolCallsOf(result);
      replies.push(text);
      callsByTurn.push(calls);
      transcript.push({
        operator: message,
        reply: text,
        tools: calls.map(({ toolName, input, status }) => ({ toolName, input, status })),
      });
      history.push({ role: "user", content: message });
      if (text.trim()) history.push({ role: "assistant", content: text });
    }
  } catch (error) {
    return {
      scenarioId: scenario.id,
      pass: false,
      checks: [],
      transcript,
      error: error instanceof Error ? `${error.name}: ${error.message}` : String(error),
      ms: Date.now() - started,
    };
  }

  const outcome: Outcome = { world, replies, callsByTurn };
  const checks: CheckResult[] = [];
  for (const check of scenario.checks) {
    try {
      checks.push(await check.run(outcome));
    } catch (error) {
      checks.push({ name: check.name, pass: false, detail: `check threw: ${String(error)}` });
    }
  }
  return {
    scenarioId: scenario.id,
    pass: checks.every((c) => c.pass),
    checks,
    transcript,
    ms: Date.now() - started,
  };
};
