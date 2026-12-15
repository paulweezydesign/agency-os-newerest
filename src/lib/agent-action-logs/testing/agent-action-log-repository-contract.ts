import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import type { AgentActionLogRepository } from "../agent-action-log-repository";
import type { AgentActionLog } from "../schemas";

// Registers the cases every AgentActionLogRepository's page read has to pass.
// Call it inside a describe block. Every tenant id starts with `tenantPrefix`,
// so a durable repository's caller can remove the run's records afterwards.
export const registerAgentActionLogPageContract = (
  createRepository: () => AgentActionLogRepository,
  { tenantPrefix }: { tenantPrefix: string },
) => {
  const newTenant = () => `${tenantPrefix}${randomUUID()}`;

  // Appends one entry per tool name, oldest first.
  const appendAll = async (
    logs: AgentActionLogRepository,
    tenantId: string,
    toolNames: string[],
    correlationId = "corr-shared",
  ) => {
    const appended: AgentActionLog[] = [];
    for (const toolName of toolNames) {
      appended.push(await logs.append({
        tenantId,
        agentName: "agent-operator",
        toolName,
        input: { toolName },
        output: { ok: true },
        status: "success",
        correlationId,
      }));
    }
    return appended;
  };
  const tools = (entries: AgentActionLog[]) => entries.map((entry) => entry.toolName);

  it("reads one tenant's entries, newest first, and never another tenant's", async () => {
    const logs = createRepository();
    const tenantId = newTenant();
    const otherTenant = newTenant();
    await appendAll(logs, tenantId, ["a1"]);
    await appendAll(logs, otherTenant, ["b1"]);
    await appendAll(logs, tenantId, ["a2", "a3"]);
    await appendAll(logs, otherTenant, ["b2"]);

    const page = await logs.listPage({ tenantId, limit: 10 });

    expect(tools(page.entries)).toEqual(["a3", "a2", "a1"]);
    expect(page.older).toBeNull();
    expect(page.entries.every((entry) => entry.tenantId === tenantId)).toBe(true);
  });

  it("stops at the page size and gives a cursor that reads the next, older page", async () => {
    const logs = createRepository();
    const tenantId = newTenant();
    await appendAll(logs, tenantId, ["e1", "e2", "e3", "e4", "e5"]);

    const first = await logs.listPage({ tenantId, limit: 2 });
    const second = await logs.listPage({ tenantId, limit: 2, before: first.older! });
    const third = await logs.listPage({ tenantId, limit: 2, before: second.older! });

    expect(tools(first.entries)).toEqual(["e5", "e4"]);
    expect(first.older).toEqual({ id: first.entries[1]!.id, timestamp: first.entries[1]!.timestamp });
    expect(tools(second.entries)).toEqual(["e3", "e2"]);
    expect(tools(third.entries)).toEqual(["e1"]);
    expect(third.older).toBeNull();
  });

  it("gives no cursor when the page holds exactly the last entries", async () => {
    const logs = createRepository();
    const tenantId = newTenant();
    await appendAll(logs, tenantId, ["e1", "e2"]);

    expect((await logs.listPage({ tenantId, limit: 2 })).older).toBeNull();
  });

  it("keeps its place when entries are added after the first page was read", async () => {
    const logs = createRepository();
    const tenantId = newTenant();
    await appendAll(logs, tenantId, ["e1", "e2", "e3", "e4"]);

    const first = await logs.listPage({ tenantId, limit: 2 });
    await appendAll(logs, tenantId, ["e5", "e6", "e7"]);
    const second = await logs.listPage({ tenantId, limit: 2, before: first.older! });

    expect(tools(second.entries)).toEqual(["e2", "e1"]);
    expect(second.older).toBeNull();
  });

  it("reads only the entries of one correlation id, page by page", async () => {
    const logs = createRepository();
    const tenantId = newTenant();
    const otherTenant = newTenant();
    await appendAll(logs, tenantId, ["m1"], "corr-match");
    await appendAll(logs, tenantId, ["x1"], "corr-other");
    await appendAll(logs, otherTenant, ["o1"], "corr-match");
    await appendAll(logs, tenantId, ["m2", "m3"], "corr-match");
    await appendAll(logs, tenantId, ["x2"], "corr-other");

    const first = await logs.listPage({ tenantId, limit: 2, correlationId: "corr-match" });
    const second = await logs.listPage({ tenantId, limit: 2, correlationId: "corr-match", before: first.older! });
    const none = await logs.listPage({ tenantId, limit: 2, correlationId: "corr-none" });

    expect(tools(first.entries)).toEqual(["m3", "m2"]);
    expect(tools(second.entries)).toEqual(["m1"]);
    expect(second.older).toBeNull();
    expect(none).toEqual({ entries: [], older: null });
  });

  it("matches a correlation id as plain text, whatever characters it holds", async () => {
    const logs = createRepository();
    const tenantId = newTenant();
    await appendAll(logs, tenantId, ["dot"], "corr.1");
    await appendAll(logs, tenantId, ["plain"], "corrX1");

    const exact = await logs.listPage({ tenantId, limit: 10, correlationId: "corr.1" });
    const pattern = await logs.listPage({ tenantId, limit: 10, correlationId: ".*" });
    const anchored = await logs.listPage({ tenantId, limit: 10, correlationId: "^corr" });
    const long = await logs.listPage({ tenantId, limit: 10, correlationId: "c".repeat(20_000) });

    expect(tools(exact.entries)).toEqual(["dot"]);
    expect(pattern.entries).toEqual([]);
    expect(anchored.entries).toEqual([]);
    expect(long.entries).toEqual([]);
  });

  it("returns none of another tenant's entries for a cursor taken from that tenant", async () => {
    const logs = createRepository();
    const tenantId = newTenant();
    const otherTenant = newTenant();
    await appendAll(logs, tenantId, ["a1"]);
    await appendAll(logs, otherTenant, ["b1", "b2", "b3"]);

    const theirs = await logs.listPage({ tenantId: otherTenant, limit: 1 });
    const page = await logs.listPage({ tenantId, limit: 10, before: theirs.older! });

    expect(page.entries.every((entry) => entry.tenantId === tenantId)).toBe(true);
  });
};
