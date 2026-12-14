import { randomUUID } from "node:crypto";
import mongoose from "mongoose";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getAgentActionLogModel } from "./agent-action-log-model";
import { InvalidAgentActionLogCursorError } from "./agent-action-log-repository";
import {
  agentActionLogPageQuery,
  createMongooseAgentActionLogRepository,
} from "./mongoose-agent-action-log-repository";
import { registerAgentActionLogPageContract } from "./testing/agent-action-log-repository-contract";

describe("agentActionLogPageQuery", () => {
  it("reads one entry past the page, for the tenant only, newest first", () => {
    expect(agentActionLogPageQuery({ tenantId: "tenant-a", limit: 50 })).toEqual({
      filter: { tenantId: "tenant-a" },
      sort: { timestamp: -1, _id: -1 },
      limit: 51,
    });
  });

  it("has an index for each page read, in the read's sort order", () => {
    const keys = getAgentActionLogModel().schema.indexes().map(([fields]) => fields);

    expect(keys).toContainEqual({ tenantId: 1, timestamp: -1, _id: -1 });
    expect(keys).toContainEqual({ tenantId: 1, correlationId: 1, timestamp: -1, _id: -1 });
  });

  it("refuses a cursor whose id is not an ObjectId, or whose time is not a time", () => {
    expect(() => agentActionLogPageQuery({ tenantId: "tenant-a", limit: 50,
      before: { timestamp: "2026-12-14T09:30:00.000Z", id: "not-an-object-id" } }))
      .toThrow(InvalidAgentActionLogCursorError);
    expect(() => agentActionLogPageQuery({ tenantId: "tenant-a", limit: 50,
      before: { timestamp: "not a time", id: new mongoose.Types.ObjectId().toString() } }))
      .toThrow(InvalidAgentActionLogCursorError);
  });
});

const uri = process.env.MONGODB_TEST_URI;
// Explicit opt-in; never connect to a production or remote database from this suite.
const enabled =
  !!uri &&
  /^mongodb:\/\/(127\.0\.0\.1|localhost):\d+\/[^?]*test[^?]*(\?|$)/.test(uri);
const tenantPrefix = `agent-action-log-test-${randomUUID()}-`;

// Every stage and index key pattern of an explain plan, classic or slot-based.
const planParts = (plan: unknown, found = { stages: [] as string[], keyPatterns: [] as unknown[] }) => {
  if (Array.isArray(plan)) {
    for (const item of plan) planParts(item, found);
  } else if (plan && typeof plan === "object") {
    const node = plan as Record<string, unknown>;
    if (typeof node.stage === "string") found.stages.push(node.stage);
    if (node.keyPattern) found.keyPatterns.push(node.keyPattern);
    for (const value of Object.values(node)) planParts(value, found);
  }
  return found;
};

describe.skipIf(!enabled)("Mongoose AgentActionLog repository pages (opt-in)", () => {
  beforeAll(async () => {
    await mongoose.connect(uri!);
    await getAgentActionLogModel().init();
  });
  afterAll(async () => {
    await getAgentActionLogModel().deleteMany({ tenantId: { $regex: `^${tenantPrefix}` } });
    await mongoose.disconnect();
  });

  registerAgentActionLogPageContract(createMongooseAgentActionLogRepository, { tenantPrefix });

  it("orders entries stored in the same millisecond by id, across a cursor", async () => {
    const tenantId = `${tenantPrefix}${randomUUID()}`;
    const timestamp = new Date("2026-12-14T09:30:00.000Z");
    const ids = [0, 1, 2].map(() => new mongoose.Types.ObjectId());
    await getAgentActionLogModel().collection.insertMany(ids.map((_id, index) => ({
      _id, tenantId, agentName: "admin", toolName: `t${index + 1}`, input: {}, output: {},
      status: "success", correlationId: "corr", timestamp,
    })));
    const logs = createMongooseAgentActionLogRepository();

    const first = await logs.listPage({ tenantId, limit: 2 });
    const second = await logs.listPage({ tenantId, limit: 2, before: first.older! });

    expect(first.entries.map((entry) => entry.toolName)).toEqual(["t3", "t2"]);
    expect(second.entries.map((entry) => entry.toolName)).toEqual(["t1"]);
  });

  it.each([
    ["all entries", undefined, { tenantId: 1, timestamp: -1, _id: -1 }],
    ["one correlation id", "corr-shared", { tenantId: 1, correlationId: 1, timestamp: -1, _id: -1 }],
  ])("reads a page of %s through an index, in index order, examining at most the page plus one", async (_what, correlationId, keyPattern) => {
    const tenantId = `${tenantPrefix}${randomUUID()}`;
    const logs = createMongooseAgentActionLogRepository();
    for (let index = 0; index < 8; index++) {
      await logs.append({ tenantId, agentName: "admin", toolName: `t${index}`, input: {}, output: {},
        status: "success", correlationId: "corr-shared" });
    }
    const first = await logs.listPage({ tenantId, limit: 3, correlationId });

    for (const before of [undefined, first.older!]) {
      const { filter, sort, limit } = agentActionLogPageQuery({ tenantId, limit: 3, correlationId, before });
      const explained: unknown = await getAgentActionLogModel().find(filter).sort(sort).limit(limit).explain("executionStats");
      const stats = (Array.isArray(explained) ? explained[0] : explained) as {
        queryPlanner: { winningPlan: unknown };
        executionStats: { totalDocsExamined: number; nReturned: number };
      };
      const { stages, keyPatterns } = planParts(stats.queryPlanner.winningPlan);

      expect(stages).toContain("IXSCAN");
      expect(stages).not.toContain("SORT");
      expect(keyPatterns).toContainEqual(keyPattern);
      expect(stats.executionStats.nReturned).toBe(4);
      expect(stats.executionStats.totalDocsExamined).toBeLessThanOrEqual(4);
    }
  });
});
