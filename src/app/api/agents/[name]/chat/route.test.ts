import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { auth } from "@/auth";
import {
  FIRST_TEXT_LIMIT_MS,
  type ChatAgent,
  type ChatStreamOutput,
} from "@/lib/agents/project-manager-chat-api";
import type { AuthSession } from "@/lib/auth/session-context";

// The real agent factories run; everything they would build or read is a double.
const deps = vi.hoisted(() => ({
  getTaskService: vi.fn(async () => ({})),
  getProjectService: vi.fn(async () => ({})),
  getClientService: vi.fn(async () => ({})),
  getArtifactService: vi.fn(async () => ({})),
  getByTenantAndId: vi.fn(async (_tenantId: string, id: string) => ({
    id,
    specialization: "Synthetic specialist",
    justification: "Synthetic check",
  })),
  getSpawnService: vi.fn(),
  actionLogs: vi.fn(() => ({})),
  getGitHubClient: vi.fn(() => ({})),
  getExaClient: vi.fn(() => ({})),
  getKnowledgeBase: vi.fn(() => ({})),
  createProjectManagerAgent: vi.fn(),
  createTeammateAgent: vi.fn(),
  createSpawnedTeammateAgent: vi.fn(),
}));
vi.mock("@/auth", () => ({ auth: vi.fn() }));
vi.mock("@/lib/tasks/get-task-service", () => ({ getTaskService: deps.getTaskService }));
vi.mock("@/lib/projects/get-project-service", () => ({ getProjectService: deps.getProjectService }));
vi.mock("@/lib/project-artifacts/get-artifact-service", () => ({ getArtifactService: deps.getArtifactService }));
vi.mock("@/lib/clients/get-client-service", () => ({ getClientService: deps.getClientService }));
vi.mock("@/lib/agents/get-spawn-service", () => ({ getSpawnService: deps.getSpawnService }));
vi.mock("@/lib/agent-action-logs/mongoose-agent-action-log-repository", () => ({
  createMongooseAgentActionLogRepository: deps.actionLogs,
}));
vi.mock("@/lib/github/get-github-client", () => ({ getGitHubClient: deps.getGitHubClient }));
vi.mock("@/lib/exa/get-exa-client", () => ({ getExaClient: deps.getExaClient }));
vi.mock("@/lib/rag/get-knowledge-base", () => ({ getKnowledgeBase: deps.getKnowledgeBase }));
// Like the other stores above: no database here. Memory's own tests are agent-memory*.test.ts.
vi.mock("@/lib/agents/agent-memory", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/agents/agent-memory")>()),
  isAgentMemoryEnabled: () => false,
  loadAgentMemory: async () => undefined,
}));
vi.mock("@/mastra/agents/project-manager", () => ({
  createProjectManagerAgent: deps.createProjectManagerAgent,
}));
vi.mock("@/mastra/agents/teammates", () => ({
  createTeammateAgent: deps.createTeammateAgent,
  createSpawnedTeammateAgent: deps.createSpawnedTeammateAgent,
}));

import { POST, maxDuration } from "./route";

const NOT_CONNECTED =
  "AI model (OpenAI) is not connected. Set OPENAI_API_KEY in the server environment.";
const FAILED =
  "The AI model did not answer. Try again; if it keeps failing, check the server log.";
const AGENTS = ["project-manager", "research", "spawned:synthetic"] as const;

class ProviderCallError extends Error {
  override name = "AI_APICallError";
}
const providerError = () =>
  new ProviderCallError("Incorrect API key provided: test-token at api.example.invalid");

/** Mirrors Mastra: textStream ends normally and the failure is left on `error`. */
const streamOutput = (chunks: string[], failure?: Error): ChatStreamOutput => {
  let finished = false;
  return {
    textStream: (async function* () {
      yield* chunks;
      finished = true;
    })(),
    get error() {
      return finished ? failure : undefined;
    },
  };
};

// The Project Manager agent is cached for the process, so every built agent delegates to this one.
let current: ChatAgent;
const builtAgent = (): ChatAgent => ({
  generate: (...args) => current.generate(...args),
  stream: (...args) => current.stream(...args),
});

const setSession = (session: AuthSession) =>
  vi.mocked(auth).mockResolvedValue(session as never);
const operator = (): AuthSession => ({
  user: { id: "user-operator", role: "agent-operator", tenantId: "tenant-synthetic" },
});

const post = (name: string, body: unknown = { message: "List the Tasks", stream: true }) =>
  POST(
    new Request(`http://localhost/api/agents/${name}/chat`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-correlation-id": "corr-route" },
      body: JSON.stringify(body),
    }),
    { params: Promise.resolve({ name }) },
  );

const builtOrRead = () => [
  deps.getTaskService,
  deps.getProjectService,
  deps.getSpawnService,
  deps.getByTenantAndId,
  deps.actionLogs,
  deps.getGitHubClient,
  deps.getExaClient,
  deps.getKnowledgeBase,
  deps.createProjectManagerAgent,
  deps.createTeammateAgent,
  deps.createSpawnedTeammateAgent,
];

let logged: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  vi.clearAllMocks();
  deps.getSpawnService.mockResolvedValue({ getByTenantAndId: deps.getByTenantAndId });
  deps.createProjectManagerAgent.mockImplementation(builtAgent);
  deps.createTeammateAgent.mockImplementation(builtAgent);
  deps.createSpawnedTeammateAgent.mockImplementation(builtAgent);
  current = {
    generate: vi.fn(async () => ({ text: "Here are the Tasks." })),
    stream: vi.fn(async () => streamOutput(["Here are ", "the Tasks."])),
  };
  vi.stubEnv("OPENAI_BASE_URL", "");
  logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(() => {
  vi.unstubAllEnvs();
  logged.mockRestore();
  vi.useRealTimers();
});

it("gives a reply its first minute before Vercel ends the function", () => {
  // 300 seconds is the Hobby plan's maximum and every plan's default with Fluid compute:
  // the longest any plan deploys. A shorter limit would cut replies that are still streaming.
  expect(maxDuration).toBe(300);
  expect(maxDuration * 1000).toBeGreaterThan(FIRST_TEXT_LIMIT_MS);
});

describe.each(AGENTS)("%s chat while OpenAI is not connected", (name) => {
  it.each([true, false])("answers 503 at once with the registry's message (stream: %s)", async (stream) => {
    setSession(operator());

    const response = await post(name, { message: "List the Tasks", stream });

    expect(response.status).toBe(503);
    expect(response.headers.get("content-type")).toContain("application/json");
    expect(await response.json()).toEqual({ error: NOT_CONNECTED });
    for (const dependency of builtOrRead()) {
      expect(dependency).not.toHaveBeenCalled();
    }
  });

  it("refuses while OPENAI_BASE_URL is set, before anything is built", async () => {
    vi.stubEnv("OPENAI_API_KEY", "test-token");
    vi.stubEnv("OPENAI_BASE_URL", "https://proxy.example.invalid/v1");
    setSession(operator());

    const response = await post(name);

    expect(response.status).toBe(503);
    const { error } = (await response.json()) as { error: string };
    expect(error).toContain("OPENAI_BASE_URL");
    expect(error).not.toContain("example.invalid");
    for (const dependency of builtOrRead()) {
      expect(dependency).not.toHaveBeenCalled();
    }
  });

  it.each([
    [null, 401, "Unauthorized"],
    [{ user: { id: "user-client", role: "client", tenantId: "tenant-synthetic" } }, 403, "Forbidden"],
    [{ user: { id: "user-viewer", role: "viewer", tenantId: "tenant-synthetic" } }, 403, "Forbidden"],
  ] as const)("still refuses %j with %i before saying anything about configuration", async (session, status, error) => {
    setSession(session);

    const response = await post(name);

    expect(response.status).toBe(status);
    expect(await response.json()).toEqual({ error });
    for (const dependency of builtOrRead()) {
      expect(dependency).not.toHaveBeenCalled();
    }
  });
});

describe("chat once OpenAI is connected", () => {
  beforeEach(() => {
    vi.stubEnv("OPENAI_API_KEY", "test-token");
    setSession(operator());
  });

  it.each(AGENTS)("streams %s's reply with the correlation id header", async (name) => {
    const response = await post(name);

    expect(response.status).toBe(200);
    expect(response.headers.get("x-correlation-id")).toBe("corr-route");
    expect(response.headers.get("x-agent-name")).toBe(name);
    expect(await response.text()).toBe("Here are the Tasks.");
  });

  it.each(AGENTS)("answers 502 JSON instead of an empty 200 when %s's first step fails", async (name) => {
    current.stream = vi.fn(async () => streamOutput([], providerError()));

    const response = await post(name);

    expect(response.status).toBe(502);
    const text = await response.text();
    expect(JSON.parse(text)).toEqual({ error: FAILED });
    expect(text).not.toContain("test-token");
    expect(text).not.toContain("example.invalid");
    expect(logged).toHaveBeenCalledWith(`[agents] ${name} chat failed: AI_APICallError`);
  });

  it.each(AGENTS)("fails %s's stream when the model fails after some text", async (name) => {
    current.stream = vi.fn(async () => streamOutput(["Here are "], providerError()));

    const response = await post(name);

    expect(response.status).toBe(200);
    const failure = await response.text().then(
      () => null,
      (error: unknown) => error,
    );
    expect(failure).toBeInstanceOf(Error);
    expect((failure as Error).message).toBe(FAILED);
  });

  it.each(AGENTS)("answers 502 JSON when %s's model sends no text for a minute", async (name) => {
    vi.useFakeTimers();
    current.stream = vi.fn(async (_message, { abortSignal }) => ({
      textStream: (async function* () {
        await new Promise((resolve) => abortSignal?.addEventListener("abort", resolve));
      })(),
    }));
    let response: Response | undefined;
    void post(name).then((answered) => {
      response = answered;
    });

    await vi.advanceTimersByTimeAsync(60_000);

    expect(response?.status).toBe(502);
    expect(await response?.json()).toEqual({ error: FAILED });
    expect(logged).toHaveBeenCalledWith(`[agents] ${name} chat failed: ChatTimedOut`);
  });

  it.each(AGENTS)("answers 502 JSON when %s's reply without streaming fails", async (name) => {
    current.generate = vi.fn(async () => {
      throw providerError();
    });

    const response = await post(name, { message: "List the Tasks" });

    expect(response.status).toBe(502);
    const text = await response.text();
    expect(JSON.parse(text)).toEqual({ error: FAILED });
    expect(text).not.toContain("test-token");
  });

  it("lets a storage failure propagate as before", async () => {
    const unavailable = new Error("Storage is unavailable");
    deps.getSpawnService.mockRejectedValue(unavailable);

    await expect(post("spawned:synthetic")).rejects.toBe(unavailable);
  });
});
