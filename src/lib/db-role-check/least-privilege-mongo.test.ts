import { randomUUID } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import mongoose from "mongoose";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { GET } from "@/app/api/health/route";
import { createMongooseAgentActionLogRepository } from "@/lib/agent-action-logs/mongoose-agent-action-log-repository";
import { createAgentRunService } from "@/lib/agent-runs/agent-run-service";
import { createMongooseAgentRunRepository } from "@/lib/agent-runs/mongoose-agent-run-repository";
import { AgentRunConflict, FIXTURE } from "@/lib/agent-runs/schemas";
import { createMongooseSpawnedAgentRepository } from "@/lib/agents/mongoose-spawned-agent-repository";
import { seedAppRecords, appModels, type SuspendedPipelineRun } from "@/lib/backup/seed-app-records";
import * as pipeline from "@/lib/client-pipeline/workflow-service";
import { getClientService } from "@/lib/clients/get-client-service";
import { ensureModelIndexes } from "@/lib/db/ensure-model-indexes";
import { apply, newLead } from "@/lib/operator-pilot/pilot";
import { getPilotStore } from "@/lib/operator-pilot/store";
import { getPolicyGateService } from "@/lib/policy-gates/get-policy-gate-service";
import { getProjectService } from "@/lib/projects/get-project-service";
import { getProjectModel } from "@/lib/projects/project-model";
import { createMongooseUatRepository } from "@/lib/uat/mongoose-uat-repository";
import { createMongooseWebhookEventRepository } from "@/lib/webhooks/mongoose-webhook-event-repository";
import { documentedCommands, NOT_AUTHORIZED, suiteTargets, withCommandMonitoring } from "../../../scripts/db-role-check/config.mjs";

type CommandEvent = { commandName: string; command?: { pipeline?: Record<string, unknown>[] }; failure?: { code?: unknown } };

// Runs only when scripts/db-role-check/run.mjs starts it, signed in as its restricted users on its own loopback mongod.
const targets = suiteTargets(process.env);
const tenantId = `role-check-${randomUUID()}`;
// The driver does not report its connection handshakes to command monitoring.
const UNMONITORED = ["hello", "isMaster"];

let emit: ReturnType<typeof vi.spyOn>;
let suspended: SuspendedPipelineRun;
const events = (name: string) =>
  (emit.mock.calls as unknown as [string, CommandEvent][]).filter(([event]) => event === name).map(([, event]) => event);

describe.skipIf(!targets)("the app's database work as a readWrite-only user (opt-in, role check)", { timeout: 120_000 }, () => {
  beforeAll(async () => {
    // Every client the app opens, Mongoose's, the Mastra store's and the pilot's, reports its commands here.
    emit = vi.spyOn(mongoose.mongo.MongoClient.prototype, "emit");
    process.env.MONGODB_URI = withCommandMonitoring(targets!.appUri);
    process.env.AGENCYOS_OPERATOR_PILOT = "true";
    process.env.AGENCYOS_OPERATOR_PILOT_MONGODB_URI = withCommandMonitoring(targets!.pilotUri);
    await mongoose.connect(process.env.MONGODB_URI);
  });

  afterAll(async () => {
    await mongoose.disconnect();
    emit.mockRestore();
    for (const name of ["MONGODB_URI", "AGENCYOS_OPERATOR_PILOT", "AGENCYOS_OPERATOR_PILOT_MONGODB_URI"]) delete process.env[name];
  });

  it("creates every model's collection and indexes", async () => {
    const models = appModels();
    for (const model of models) {
      await ensureModelIndexes(model);
      await model.createIndexes();
    }
    const collections = (await mongoose.connection.db!.listCollections({}, { nameOnly: true }).toArray()).map((info) => info.name);
    expect(collections).toEqual(expect.arrayContaining(models.map((model) => model.collection.collectionName)));
    expect(await mongoose.connection.db!.collection("webhookevents").indexExists("provider_1_eventId_1")).toBe(true);
  });

  it("writes one of every kind of record through the app's services, models and stores", async () => {
    suspended = await seedAppRecords(tenantId);
    const collections = (await mongoose.connection.db!.listCollections({}, { nameOnly: true }).toArray()).map((info) => info.name);
    expect(collections).toContain("mastra_workflow_snapshot");
  });

  it("resumes the suspended client pipeline from its stored snapshot once its gate is denied", async () => {
    await (await getPolicyGateService()).deny({ tenantId, gateId: suspended.gateId, decidedBy: "test-operator", correlationId: suspended.correlationId });
    const finished = await pipeline.resumeClientPipelineWorkflow(tenantId, suspended.clientId, suspended.runId);
    expect(finished).toMatchObject({ engineState: "success", status: "completed" });
    expect(finished.gates[0]).toMatchObject({ id: suspended.gateId, status: "denied" });
  });

  it("commits an agent run's transactions, and aborts one that must not proceed", async () => {
    const service = createAgentRunService(createMongooseAgentRunRepository(), {
      modelId: "injected-test-model",
      orchestrate: async (_prompt, createTask) => {
        await createTask({ title: "Synthetic Task", description: "Write an internal fictional brief" });
      },
      produceBrief: async () => ({ title: "Synthetic brief", body: "Fictional content only" }),
    });
    const project = await new (getProjectModel())({ tenantId, clientId: suspended.clientId, name: "Synthetic Project", budget: 0, timelineStart: "2026-01-01", timelineEnd: "2026-01-02" }).save();
    const run = { tenantId, projectId: project._id.toString(), runId: randomUUID(), actorId: "test-operator", fixtureId: FIXTURE.id };
    expect(await service.start(run)).toMatchObject({ state: "completed" });

    // The seeded Project has a repository, so admission throws inside its transaction and aborts it.
    const linked = await getProjectModel().findOne({ tenantId, name: "Storefront rebuild" }).exec();
    await expect(service.start({ ...run, projectId: linked!._id.toString(), runId: randomUUID() })).rejects.toBeInstanceOf(AgentRunConflict);
  });

  it("updates, upserts, deletes and counts through the repositories that do", async () => {
    const webhooks = createMongooseWebhookEventRepository();
    const event = { provider: "stripe" as const, eventId: `role-check-${randomUUID()}` };
    const claim = await webhooks.start(event);
    expect(claim.status).toBe("started");
    // A second delivery of the same event: the insert is refused and the lapsed-claim takeover matches nothing.
    expect(await webhooks.start(event)).toEqual({ status: "in_progress" });
    expect(await webhooks.finish(event, (claim as { claimId: string }).claimId)).toBe(true);
    const released = { provider: "stripe" as const, eventId: `role-check-${randomUUID()}` };
    await webhooks.release(released, ((await webhooks.start(released)) as { claimId: string }).claimId);
    expect(await webhooks.get(released)).toBeNull();

    const projectId = (await getProjectModel().findOne({ tenantId, name: "Storefront rebuild" }).exec())!._id.toString();
    const uat = await createMongooseUatRepository().createOrReplaceUnsigned({ tenantId, projectId: new mongoose.Types.ObjectId().toString(), labels: ["Pages load"] });
    expect(uat?.items).toHaveLength(1);

    // More records than one cursor batch holds (101), so reading them all needs getMore.
    const agents = createMongooseSpawnedAgentRepository();
    for (let index = 0; index < 110; index++) {
      await agents.create({ tenantId, projectId, specialization: `Reviewer ${index}`, justification: "Role check", createdBy: "Project Manager" });
    }
    expect(await agents.listByTenantAndProject(tenantId, projectId)).toHaveLength(111);
    expect(await agents.countByTenantAndProject(tenantId, projectId)).toBe(111);
  });

  it("appends an audit entry to each Client and Project write a person makes", async () => {
    const actor = () => ({ actorName: "test-operator", correlationId: randomUUID() });
    const writes = [actor(), actor(), actor(), actor()];
    const client = await (await getClientService()).create({ tenantId, name: "Audited Client Ltd.", contactEmail: "audited@example.test", ...writes[0] });
    const projects = await getProjectService();
    const project = await projects.create({ tenantId, clientId: client.id, name: "Audited Project", budget: 1000, timelineStart: "2026-01-01", timelineEnd: "2026-02-01", ...writes[1] });
    await projects.recordSpend({ tenantId, projectId: project.id, amount: 900, ...writes[2] });
    await projects.bindGithubRepo({ tenantId, projectId: project.id, githubRepo: "example-org/audited-repo", ...writes[3] });

    const logs = createMongooseAgentActionLogRepository();
    const entries = await Promise.all(writes.map(({ correlationId }) => logs.listByCorrelationId(tenantId, correlationId)));
    expect(entries.map((list) => list.map((entry) => entry.toolName))).toEqual([["clients.create"], ["projects.create"], ["projects.recordSpend"], ["projects.bindGithubRepo"]]);

    // The audit log page's two reads: the newest page, then the page after its cursor.
    const newest = await logs.listPage({ tenantId, limit: 2 });
    expect(newest.entries.map((entry) => entry.toolName)).toEqual(["projects.bindGithubRepo", "projects.recordSpend"]);
    expect(newest.older).not.toBeNull();
    const older = await logs.listPage({ tenantId, limit: 2, before: newest.older ?? undefined });
    expect(older.entries.map((entry) => entry.toolName)).toEqual(["projects.create", "clients.create"]);
    const filtered = await logs.listPage({ tenantId, limit: 2, correlationId: writes[0].correlationId });
    expect(filtered.entries.map((entry) => entry.toolName)).toEqual(["clients.create"]);
  });

  it("answers the health check through the real route handler", async () => {
    const response = await GET();
    expect(response.status).toBe(200);
    expect(await response.text()).toBe('{"status":"ok"}');
  });

  it("saves, reads and updates an operator pilot lead as the pilot user, in the pilot's database", async () => {
    const store = await getPilotStore();
    const actor = { userId: "test-operator", tenantId };
    const lead = newLead({ id: randomUUID(), name: "Fictional Lead", email: "lead@example.test" }, actor, "2026-12-14T10:00:00.000Z");
    expect(await store.insert(lead)).toBe(true);
    expect(await store.get(tenantId, lead.id)).toEqual(lead);
    const change = apply(lead, { kind: "assess", version: 0, requestId: randomUUID(), score: 75, reason: "Fictional fit" }, actor, "2026-12-14T10:05:00.000Z");
    expect(change.kind).toBe("write");
    expect(await store.replace((change as { lead: typeof lead }).lead, 0)).toBe(true);
    expect((await store.get(tenantId, lead.id))?.version).toBe(1);
    expect((await store.list(tenantId)).map((summary) => summary.id)).toEqual([lead.id]);
  });

  it("sent every command the document lists, and no other, and was never refused", async () => {
    // Closing the connection ends its server sessions (endSessions).
    await mongoose.disconnect();
    const documented = documentedCommands(await readFile(path.join(process.cwd(), "docs/data-safety.md"), "utf8"));
    const sent = [...new Set(events("commandStarted").map((event) => event.commandName))].sort();
    await writeFile(targets!.report, JSON.stringify({ commands: sent }));

    expect(sent.filter((command) => !documented.commands.includes(command))).toEqual([]);
    expect(documented.commands.filter((command) => !UNMONITORED.includes(command) && !sent.includes(command))).toEqual([]);
    const stages = events("commandStarted").filter((event) => event.commandName === "aggregate").flatMap((event) => event.command!.pipeline!.flatMap(Object.keys));
    expect([...new Set(stages)].sort()).toEqual(documented.stages);
    expect(events("commandFailed").filter((event) => event.failure?.code === NOT_AUTHORIZED).map((event) => event.commandName)).toEqual([]);
  });
});
