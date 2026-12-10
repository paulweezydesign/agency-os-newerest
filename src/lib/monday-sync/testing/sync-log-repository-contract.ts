import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import type { SyncLogRepository } from "../sync-log-repository";
import { syncLogOutcomeSchema } from "../sync-log-schemas";

const tick = () => new Promise((resolve) => setTimeout(resolve, 5));

// Registers the cases every Monday.com SyncLogRepository has to pass. Call it
// inside a describe block. Every tenant id starts with `tenantPrefix`, so a
// durable repository's caller can remove the run's records afterwards.
export const registerSyncLogRepositoryContract = (
  createRepository: () => SyncLogRepository,
  { tenantPrefix }: { tenantPrefix: string },
) => {
  const newTenant = () => `${tenantPrefix}${randomUUID()}`;

  it("appends an entry and returns it with an id and creation time", async () => {
    const syncLogs = createRepository();
    const tenantId = newTenant();

    const log = await syncLogs.append({
      tenantId,
      taskId: "task-1",
      mondayItemId: "1234567890",
      direction: "inbound",
      outcome: "rejected-field",
      message: "Rejected Monday.com edits to AgencyOS-owned title.",
      rejectedFields: ["title"],
      details: { attemptedTitle: "Hijacked" },
    });

    expect(log).toEqual({
      id: expect.any(String),
      tenantId,
      taskId: "task-1",
      mondayItemId: "1234567890",
      direction: "inbound",
      outcome: "rejected-field",
      message: "Rejected Monday.com edits to AgencyOS-owned title.",
      rejectedFields: ["title"],
      details: { attemptedTitle: "Hijacked" },
      createdAt: expect.any(String),
    });
    expect(Number.isNaN(Date.parse(log.createdAt))).toBe(false);
    expect(await syncLogs.listByTenant(tenantId)).toEqual([log]);
  });

  it("keeps every outcome, including error", async () => {
    const syncLogs = createRepository();
    const tenantId = newTenant();

    for (const outcome of syncLogOutcomeSchema.options) {
      await syncLogs.append({ tenantId, direction: "outbound", outcome, message: outcome });
    }

    const outcomes = (await syncLogs.listByTenant(tenantId)).map((log) => log.outcome);
    expect(outcomes.sort()).toEqual([...syncLogOutcomeSchema.options].sort());
  });

  it("lists only the tenant's entries, newest first, up to the limit", async () => {
    const syncLogs = createRepository();
    const tenantId = newTenant();
    const otherTenant = newTenant();
    for (const message of ["first", "second", "third"]) {
      await syncLogs.append({ tenantId, direction: "outbound", outcome: "success", message });
      await tick();
    }
    await syncLogs.append({
      tenantId: otherTenant,
      direction: "outbound",
      outcome: "error",
      message: "other tenant",
    });

    expect((await syncLogs.listByTenant(tenantId)).map((log) => log.message)).toEqual([
      "third",
      "second",
      "first",
    ]);
    expect((await syncLogs.listByTenant(tenantId, 2)).map((log) => log.message)).toEqual([
      "third",
      "second",
    ]);
    expect(await syncLogs.listByTenant(newTenant())).toEqual([]);
  });
};
