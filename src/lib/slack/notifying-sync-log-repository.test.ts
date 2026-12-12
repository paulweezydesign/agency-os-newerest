import { describe, expect, it, vi } from "vitest";
import { createInMemorySyncLogRepository as createLinearLogs } from "@/lib/linear/sync-log-repository";
import { createInMemorySyncLogRepository as createMondayLogs } from "@/lib/monday-sync/sync-log-repository";
import { createNotifyingSyncLogRepository } from "./notifying-sync-log-repository";

const entry = (outcome: "success" | "conflict" | "rejected-field" | "error") => ({
  tenantId: "tenant-a",
  taskId: "task-1",
  direction: "outbound" as const,
  outcome,
  message: `Synthetic ${outcome}`,
});

describe.each([
  { tracker: "linear" as const, createInner: createLinearLogs },
  { tracker: "monday" as const, createInner: createMondayLogs },
])("createNotifyingSyncLogRepository for $tracker", ({ tracker, createInner }) => {
  it.each(["conflict", "rejected-field", "error"] as const)(
    "posts a %s entry to Slack after storing it",
    async (outcome) => {
      const inner = createInner();
      const notifySyncFailure = vi.fn(async () => undefined);
      const syncLogs = createNotifyingSyncLogRepository(inner, { notifySyncFailure }, tracker);

      const log = await syncLogs.append(entry(outcome));

      expect(await inner.listByTenant("tenant-a")).toEqual([log]);
      expect(notifySyncFailure).toHaveBeenCalledExactlyOnceWith({
        tenantId: "tenant-a",
        tracker,
        log,
        correlationId: expect.any(String),
      });
    },
  );

  it("does not post a success", async () => {
    const notifySyncFailure = vi.fn(async () => undefined);
    const syncLogs = createNotifyingSyncLogRepository(createInner(), { notifySyncFailure }, tracker);

    await syncLogs.append(entry("success"));

    expect(notifySyncFailure).not.toHaveBeenCalled();
    expect(await syncLogs.listByTenant("tenant-a")).toHaveLength(1);
  });

  it("posts nothing when the entry could not be stored", async () => {
    const inner = createInner();
    vi.spyOn(inner, "append").mockRejectedValueOnce(new Error("Synthetic storage unavailable"));
    const notifySyncFailure = vi.fn(async () => undefined);
    const syncLogs = createNotifyingSyncLogRepository(inner, { notifySyncFailure }, tracker);

    await expect(syncLogs.append(entry("error"))).rejects.toThrow("Synthetic storage unavailable");
    expect(notifySyncFailure).not.toHaveBeenCalled();
  });
});
