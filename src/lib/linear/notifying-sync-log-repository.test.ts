import { describe, expect, it, vi } from "vitest";
import { createNotifyingLinearSyncLogRepository } from "./notifying-sync-log-repository";
import { createInMemorySyncLogRepository } from "./sync-log-repository";

const entry = (outcome: "success" | "conflict" | "rejected-field" | "error") => ({
  tenantId: "tenant-a",
  taskId: "task-1",
  direction: "outbound" as const,
  outcome,
  message: `Synthetic ${outcome}`,
});

describe("createNotifyingLinearSyncLogRepository", () => {
  it.each(["conflict", "rejected-field", "error"] as const)(
    "posts a %s entry to Slack after storing it",
    async (outcome) => {
      const inner = createInMemorySyncLogRepository();
      const notifySyncFailure = vi.fn(async () => undefined);
      const syncLogs = createNotifyingLinearSyncLogRepository(inner, { notifySyncFailure });

      const log = await syncLogs.append(entry(outcome));

      expect(await inner.listByTenant("tenant-a")).toEqual([log]);
      expect(notifySyncFailure).toHaveBeenCalledExactlyOnceWith({
        tenantId: "tenant-a",
        tracker: "linear",
        log,
        correlationId: expect.any(String),
      });
    },
  );

  it("does not post a success", async () => {
    const notifySyncFailure = vi.fn(async () => undefined);
    const syncLogs = createNotifyingLinearSyncLogRepository(
      createInMemorySyncLogRepository(),
      { notifySyncFailure },
    );

    await syncLogs.append(entry("success"));

    expect(notifySyncFailure).not.toHaveBeenCalled();
    expect(await syncLogs.listByTenant("tenant-a")).toHaveLength(1);
  });
});
