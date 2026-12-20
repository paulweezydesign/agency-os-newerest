import { RequestContext } from "@mastra/core/request-context";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createInMemoryAgentActionLogRepository,
  type AgentActionLogRepository,
} from "@/lib/agent-action-logs/agent-action-log-repository";
import { createClientPipelineService } from "@/lib/client-pipeline/client-pipeline-service";
import { createInMemoryClientRepository } from "@/lib/clients/client-repository";
import { createClientService } from "@/lib/clients/client-service";
import { createRunClientPipelineTool } from "./pipeline-tools";

const context = (correlationId: string) => {
  const requestContext = new RequestContext();
  requestContext.set("tenantId", "tenant-a");
  requestContext.set("correlationId", correlationId);
  // Unit tests only need requestContext; cast past Mastra's observe requirement.
  return { requestContext } as never;
};

describe("runClientPipeline tool when the audit log cannot be written", () => {
  /**
   * From here on every append fails as a database write does: a round trip
   * later, so a tool has to wait for it, and with a host in its message.
   */
  const failAppends = (actionLogs: AgentActionLogRepository) => {
    vi.spyOn(actionLogs, "append").mockImplementation(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
      throw Object.assign(new Error("connection to db.example.test:27017 closed"), { name: "MongoNetworkError" });
    });
    return vi.spyOn(console, "error").mockImplementation(() => undefined);
  };

  const pipelineTool = (actionLogs: AgentActionLogRepository) =>
    createRunClientPipelineTool({
      pipeline: createClientPipelineService({
        clients: createClientService(createInMemoryClientRepository()),
        policyGates: { request: vi.fn() },
      }),
      actionLogs,
      agentName: "prospector",
    });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("fails with the pipeline's own error, not the error entry's", async () => {
    const actionLogs = createInMemoryAgentActionLogRepository();
    const tool = pipelineTool(actionLogs);
    const logged = failAppends(actionLogs);

    const failure = await tool
      .execute!({ clientId: "client-missing", leadScore: 80 }, context("corr-down-pipeline"))
      .then(() => undefined, (error: unknown) => error);

    expect(failure).toHaveProperty("message", "Client not found for tenant");
    expect(logged.mock.calls).toEqual([
      [
        "[agents] prospector runClientPipeline failed and its error entry was not written (correlation corr-down-pipeline): MongoNetworkError",
      ],
    ]);
  });

  it("still writes the error entry when the log works, and rethrows the pipeline's error", async () => {
    const actionLogs = createInMemoryAgentActionLogRepository();
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);

    await expect(
      pipelineTool(actionLogs).execute!({ clientId: "client-missing", leadScore: 80 }, context("corr-refused")),
    ).rejects.toThrow("Client not found for tenant");

    expect(await actionLogs.listByCorrelationId("tenant-a", "corr-refused")).toEqual([
      expect.objectContaining({
        agentName: "prospector",
        toolName: "runClientPipeline",
        status: "error",
        output: { error: "Client not found for tenant" },
      }),
    ]);
    expect(logged).not.toHaveBeenCalled();
  });
});
