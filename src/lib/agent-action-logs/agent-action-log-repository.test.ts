import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createInMemoryAgentActionLogRepository,
  toAgentActionLogPage,
} from "./agent-action-log-repository";
import { registerAgentActionLogPageContract } from "./testing/agent-action-log-repository-contract";

describe("in-memory AgentActionLog repository pages", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  registerAgentActionLogPageContract(createInMemoryAgentActionLogRepository, {
    tenantPrefix: "audit-page-",
  });

  it("orders entries of the same millisecond by when they were appended, across a cursor", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-14T09:30:00.000Z"));
    const logs = createInMemoryAgentActionLogRepository();
    for (const toolName of ["t1", "t2", "t3"]) {
      await logs.append({ tenantId: "tenant-a", agentName: "admin", toolName, input: {}, output: {},
        status: "success", correlationId: "corr" });
    }

    const first = await logs.listPage({ tenantId: "tenant-a", limit: 2 });
    const second = await logs.listPage({ tenantId: "tenant-a", limit: 2, before: first.older! });

    expect(first.entries.map((entry) => entry.toolName)).toEqual(["t3", "t2"]);
    expect(second.entries.map((entry) => entry.toolName)).toEqual(["t1"]);
  });
});

describe("toAgentActionLogPage", () => {
  const entry = (id: string) => ({ id, tenantId: "t", agentName: "a", toolName: id, input: {}, output: {},
    status: "success" as const, correlationId: "c", timestamp: `2026-12-14T09:30:0${id}.000Z` });

  it("keeps the page size and points the cursor at the last entry kept when one more was read", () => {
    expect(toAgentActionLogPage([entry("3"), entry("2"), entry("1")], 2)).toEqual({
      entries: [entry("3"), entry("2")],
      older: { id: "2", timestamp: "2026-12-14T09:30:02.000Z" },
    });
  });

  it("gives no cursor when nothing more was read", () => {
    expect(toAgentActionLogPage([entry("2"), entry("1")], 2).older).toBeNull();
    expect(toAgentActionLogPage([], 2)).toEqual({ entries: [], older: null });
  });
});
