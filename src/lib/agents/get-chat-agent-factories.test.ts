import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { IntegrationNotConfiguredError } from "@/lib/integrations/errors";

const deps = vi.hoisted(() => ({
  getTaskService: vi.fn(async () => ({})),
  getProjectService: vi.fn(async () => ({})),
  getClientService: vi.fn(async () => ({})),
  getArtifactService: vi.fn(async () => ({})),
  getSpawnService: vi.fn(),
  getByTenantAndId: vi.fn(async (_tenantId: string, id: string) => ({
    id,
    specialization: "Synthetic specialist",
    justification: "Synthetic check",
  })),
  actionLogs: vi.fn(() => ({})),
  createProjectManagerAgent: vi.fn(() => ({ id: "project-manager" })),
  createTeammateAgent: vi.fn(() => ({ id: "teammate" })),
  createSpawnedTeammateAgent: vi.fn(() => ({ id: "spawned" })),
}));
vi.mock("@/lib/tasks/get-task-service", () => ({ getTaskService: deps.getTaskService }));
vi.mock("@/lib/projects/get-project-service", () => ({ getProjectService: deps.getProjectService }));
vi.mock("@/lib/project-artifacts/get-artifact-service", () => ({ getArtifactService: deps.getArtifactService }));
vi.mock("@/lib/clients/get-client-service", () => ({ getClientService: deps.getClientService }));
vi.mock("./get-spawn-service", () => ({ getSpawnService: deps.getSpawnService }));
vi.mock("@/lib/agent-action-logs/mongoose-agent-action-log-repository", () => ({
  createMongooseAgentActionLogRepository: deps.actionLogs,
}));
vi.mock("@/mastra/agents/project-manager", () => ({
  createProjectManagerAgent: deps.createProjectManagerAgent,
}));
vi.mock("@/mastra/agents/teammates", () => ({
  createTeammateAgent: deps.createTeammateAgent,
  createSpawnedTeammateAgent: deps.createSpawnedTeammateAgent,
}));

import { getProjectManagerAgent } from "./get-project-manager-agent";
import { getSpawnedTeammateAgent } from "./get-spawned-teammate-agent";
import { getTeammateAgent } from "./get-teammate-agent";

const CONNECTED = { OPENAI_API_KEY: "test-token" };

const factories = [
  ["the Project Manager", (env: Record<string, string>) => getProjectManagerAgent(env)],
  ["a seed teammate", (env: Record<string, string>) => getTeammateAgent("research", env)],
  [
    "a spawned teammate",
    (env: Record<string, string>) =>
      getSpawnedTeammateAgent("tenant-synthetic", "spawned:synthetic", env),
  ],
] as const;

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("OPENAI_BASE_URL", "");
  deps.getSpawnService.mockResolvedValue({ getByTenantAndId: deps.getByTenantAndId });
});
afterEach(() => {
  vi.unstubAllEnvs();
});

describe.each(factories)("building %s", (_label, build) => {
  it("refuses before reading or building anything while OpenAI is not connected", async () => {
    await expect(build({})).rejects.toBeInstanceOf(IntegrationNotConfiguredError);
    for (const dependency of Object.values(deps)) {
      expect(dependency).not.toHaveBeenCalled();
    }
  });

  it("refuses before reading or building anything while OPENAI_BASE_URL is set", async () => {
    await expect(
      build({ ...CONNECTED, OPENAI_BASE_URL: "https://proxy.example.invalid/v1" }),
    ).rejects.toThrow("OPENAI_BASE_URL");
    for (const dependency of Object.values(deps)) {
      expect(dependency).not.toHaveBeenCalled();
    }
  });

  it("builds the agent once OpenAI is connected", async () => {
    await expect(build(CONNECTED)).resolves.toBeTruthy();
  });

  it("still refuses after an agent was built while OpenAI was connected", async () => {
    await build(CONNECTED);

    await expect(build({})).rejects.toBeInstanceOf(IntegrationNotConfiguredError);
    await expect(
      build({ ...CONNECTED, OPENAI_BASE_URL: "https://proxy.example.invalid/v1" }),
    ).rejects.toThrow("OPENAI_BASE_URL");
  });
});
