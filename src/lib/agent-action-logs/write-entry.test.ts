import { afterEach, describe, expect, it, vi } from "vitest";
import { createInMemoryAgentActionLogRepository } from "./agent-action-log-repository";
import { appendWriteEntry, AuditEntryNotWrittenError } from "./write-entry";

describe("appendWriteEntry when the entry cannot be written", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it.each([
    ["Task", { clientId: "client-1", projectId: "project-1", taskId: "task-1" }, "task-1"],
    ["Project", { clientId: "client-1", projectId: "project-1" }, "project-1"],
    ["Client", { clientId: "client-1" }, "client-1"],
  ])("names the %s in its [audit] line", async (_record, ids, named) => {
    const actionLogs = createInMemoryAgentActionLogRepository();
    vi.spyOn(actionLogs, "append").mockRejectedValue(new Error("log store down"));
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);

    await expect(
      appendWriteEntry(
        actionLogs,
        { actorName: "agent-operator", correlationId: "corr-1" },
        { tenantId: "tenant-a", toolName: "records.write", input: {}, output: {}, ...ids },
      ),
    ).rejects.toBeInstanceOf(AuditEntryNotWrittenError);
    expect(logged).toHaveBeenCalledWith(
      `[audit] records.write for ${named} (correlation corr-1) has no audit entry and was kept: Error`,
    );
  });
});
