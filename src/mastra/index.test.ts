import {
  APICallError,
  type LanguageModelV2,
  type LanguageModelV2StreamPart,
} from "@ai-sdk/provider";
import { ConsoleLogger } from "@mastra/core/logger";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createInMemoryAgentActionLogRepository } from "@/lib/agent-action-logs/agent-action-log-repository";
import {
  AGENT_CHAT_FAILED_MESSAGE,
  handleProjectManagerChat,
} from "@/lib/agents/project-manager-chat-api";
import { SEED_TEAMMATE_ROLES } from "@/lib/agents/seed-roster";
import type { AuthSession } from "@/lib/auth/session-context";
import { createInMemoryClientRepository } from "@/lib/clients/client-repository";
import { createClientService } from "@/lib/clients/client-service";
import { createInMemoryGitHubClient } from "@/lib/github/github-client.fake";
import { createInMemoryBudgetAlertRepository } from "@/lib/projects/budget-alert-repository";
import { createInMemoryProjectRepository } from "@/lib/projects/project-repository";
import { createProjectService } from "@/lib/projects/project-service";
import { createInMemoryTaskRepository } from "@/lib/tasks/task-repository";
import { createTaskService } from "@/lib/tasks/task-service";
import type { ProjectManagerAgentDeps } from "./agents/project-manager";
import { createMastraApp, mastra } from "./index";

const projectManagerDeps = (
  model?: LanguageModelV2,
): ProjectManagerAgentDeps => {
  const clients = createClientService(createInMemoryClientRepository());
  const projectService = createProjectService(
    createInMemoryProjectRepository(),
    clients,
    createInMemoryBudgetAlertRepository(),
  );
  const actionLogs = createInMemoryAgentActionLogRepository();
  const taskService = createTaskService(
    createInMemoryTaskRepository(),
    projectService,
    actionLogs,
  );

  return {
    taskService,
    actionLogs,
    projectService,
    github: createInMemoryGitHubClient(),
    model,
  };
};

describe("createMastraApp", () => {
  it("registers the bounded workflow without requiring credentials or agent dependencies", () => {
    const app = createMastraApp();

    expect(app).toBeDefined();
    expect(app.listAgents()).toEqual({});
    expect(app.listTools()).toEqual({});
    expect(Object.keys(app.listWorkflows())).toEqual(["clientPipeline"]);
    expect(app.getWorkflow("clientPipeline").id).toBe("client-pipeline");

    expect(mastra).toBeDefined();
    expect(mastra.listAgents()).toEqual({});
    expect(mastra.getWorkflow("clientPipeline").id).toBe("client-pipeline");
  });

  it("keeps Mastra's console logger when no agent is registered, as for the client pipeline", () => {
    expect(createMastraApp().getLogger()).toBeInstanceOf(ConsoleLogger);
    expect(mastra.getLogger()).toBeInstanceOf(ConsoleLogger);
  });

  it("registers PM, seed teammates, and tools when deps are provided", () => {
    const app = createMastraApp({ projectManagerDeps: projectManagerDeps() });

    const agents = app.listAgents();
    expect(app.getWorkflow("clientPipeline").id).toBe("client-pipeline");
    const agentIds = Object.values(agents).map((agent) => agent.id).sort();
    expect(agentIds).toEqual(
      ["project-manager", ...SEED_TEAMMATE_ROLES].sort(),
    );
    expect(agents.projectManager.id).toBe("project-manager");

    const tools = app.listTools() ?? {};
    expect(Object.keys(tools).sort()).toEqual([
      "assignTask",
      "createTask",
      "listTasks",
      "openPullRequestFromTask",
      "reportStatus",
    ]);
  });
});

// A model that fails the way OpenAI does, without the network: every field Mastra could print carries the marker.
const MARKER = "provider-marker-e61d";
type ModelFailure = "refused" | "dropped";
const failingModel = (failure: ModelFailure): LanguageModelV2 => {
  const refuse = async () => {
    throw new APICallError({
      message: `Incorrect API key provided: ${MARKER}`,
      url: `https://${MARKER}.example.invalid/v1/chat/completions`,
      requestBodyValues: { model: MARKER },
      statusCode: 401,
      responseHeaders: { "x-request-id": MARKER },
      responseBody: JSON.stringify({ error: { message: MARKER } }),
    });
  };
  // The connection drops once the response has begun: Node's fetch errors the body with a TypeError.
  const drop = async () => ({
    stream: new ReadableStream<LanguageModelV2StreamPart>({
      start: (controller) => {
        controller.enqueue({ type: "stream-start", warnings: [] });
        controller.error(
          new TypeError("terminated", {
            cause: new Error(`read ECONNRESET ${MARKER}`),
          }),
        );
      },
    }),
  });
  return {
    specificationVersion: "v2",
    provider: "stand-in",
    modelId: "stand-in-model",
    supportedUrls: {},
    doGenerate: refuse,
    doStream: failure === "refused" ? refuse : drop,
  };
};

const operatorSession: AuthSession = {
  user: {
    id: "user-operator",
    role: "agent-operator",
    tenantId: "tenant-default",
  },
};

describe("a Project Manager registered by createMastraApp when its model call fails", () => {
  const methods = ["debug", "error", "info", "log", "trace", "warn"] as const;
  let consoleCalls: () => unknown[][];
  beforeEach(() => {
    const spies = methods.map((method) =>
      vi.spyOn(console, method).mockImplementation(() => undefined),
    );
    consoleCalls = () => spies.flatMap((spy) => spy.mock.calls);
    vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("no network in tests"));
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it.each([
    ["refused", false, "AI_APICallError"],
    ["refused", true, "AI_APICallError"],
    ["dropped", true, "TypeError"],
  ] as const)(
    "logs only the error's class (%s, stream: %s)",
    async (failure, stream, errorClass) => {
      const app = createMastraApp({
        projectManagerDeps: projectManagerDeps(failingModel(failure)),
      });

      const result = await handleProjectManagerChat({
        session: operatorSession,
        body: { message: "List the Tasks", stream },
        agent: app.listAgents().projectManager,
      });

      expect(result).toEqual({
        status: 502,
        body: { error: AGENT_CHAT_FAILED_MESSAGE },
      });
      expect(consoleCalls()).toEqual([
        [`[agents] project-manager chat failed: ${errorClass}`],
      ]);
      expect(globalThis.fetch).not.toHaveBeenCalled();
    },
  );
});
