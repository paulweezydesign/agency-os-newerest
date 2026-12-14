import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { cp, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import mongoose from "mongoose";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getAgentActionLogModel } from "@/lib/agent-action-logs/agent-action-log-model";
import { getAgentRunModel } from "@/lib/agent-runs/agent-run-model";
import { getSpawnedAgentModel } from "@/lib/agents/spawned-agent-model";
import { getChangeRequestModel } from "@/lib/change-requests/change-request-model";
import { getClientPipelineRunModel } from "@/lib/client-pipeline/workflow-model";
import * as pipeline from "@/lib/client-pipeline/workflow-service";
import { getClientModel } from "@/lib/clients/client-model";
import { getClientService } from "@/lib/clients/get-client-service";
import { getDesignReviewModel } from "@/lib/design-reviews/design-review-model";
import { getSyncLogModel as getLinearSyncLogModel } from "@/lib/linear/sync-log-model";
import { getSyncLogModel as getMondaySyncLogModel } from "@/lib/monday-sync/sync-log-model";
import { newLead } from "@/lib/operator-pilot/pilot";
import { mongoPilotStore } from "@/lib/operator-pilot/store";
import { getPolicyGateService } from "@/lib/policy-gates/get-policy-gate-service";
import { getPolicyGateModel } from "@/lib/policy-gates/policy-gate-model";
import { getProjectArtifactModel } from "@/lib/project-artifacts/artifact-model";
import { getBudgetAlertModel } from "@/lib/projects/budget-alert-model";
import { getProjectModel } from "@/lib/projects/project-model";
import { getKnowledgeDocumentModel } from "@/lib/rag/knowledge-document-model";
import { getDepositRequestModel } from "@/lib/stripe/deposit-request-model";
import { getTaskModel } from "@/lib/tasks/task-model";
import { getUatChecklistModel } from "@/lib/uat/uat-checklist-model";
import { getWebhookEventModel } from "@/lib/webhooks/webhook-event-model";
import {
  BackupError,
  backupDatabase,
  checkBackupFolder,
  describeDeployment,
  mongoSource,
  openDatabase,
  restoreDatabase,
  verifyDatabase,
} from "../../../scripts/backup/lib.mjs";

const { BSON } = mongoose.mongo;
const { Binary, BSONRegExp, Decimal128, Double, Int32, Long, MaxKey, MinKey, ObjectId, Timestamp, UUID } = BSON;
type Db = mongoose.mongo.Db;
type MongoClient = mongoose.mongo.MongoClient;

const uri = process.env.MONGODB_TEST_URI;
// Explicit opt-in; never connect to a production or remote database from this suite.
const enabled = !!uri && /^mongodb:\/\/(127\.0\.0\.1|localhost):\d+\/[^?]*test[^?]*(\?|$)/.test(uri);

// Every database of this run has a name of its own and is dropped afterwards.
const run = randomUUID().replace(/-/g, "").slice(0, 12);
const databaseUri = (name: string) => uri!.replace(/^(mongodb:\/\/[^/]+\/)[^?]*/, `$1${name}`);
const sourceName = `backup_test_${run}_source`;
const tenantId = `backup-test-${run}`;

const READS = ["find", "getMore", "listCollections", "listIndexes"];
const RESTORE_COMMANDS = [...READS, "create", "createIndexes", "insert"];

const clients: MongoClient[] = [];
const databases = new Set<string>([sourceName]);
let scratch: string;
let directory: string;
let manifestSha256: string;
let sourceDb: Db;
let sourceClient: MongoClient;
let deployment: string;
let suspended: { clientId: string; runId: string; correlationId: string; gateId: string; mastraRunId: string };

/** The same database spelled another way: the other loopback name in upper case, and one more option. */
const respelledUri = (name: string) => {
  const spelled = databaseUri(name).replace(/^mongodb:\/\/[^/]+/, (hosts) =>
    hosts.replace(/127\.0\.0\.1|localhost/i, (host) => (host === "127.0.0.1" ? "LOCALHOST" : "127.0.0.1")),
  );
  return `${spelled}${spelled.includes("?") ? "&" : "?"}appName=respelled`;
};

/** Opens one of this run's databases the way the command-line tool does, recording every command sent. */
const open = async (name: string, uriFor = databaseUri) => {
  databases.add(name);
  const commands: string[] = [];
  const { client, db } = await openDatabase("TEST_URI", { TEST_URI: uriFor(name) }, { monitorCommands: true });
  client.on("commandStarted", (event) => commands.push(event.commandName));
  clients.push(client);
  return { client, db, commands };
};

const openRespelled = (name: string) => open(name, respelledUri);

let targets = 0;
const openTarget = () => open(`backup_test_${run}_target_${(targets += 1)}`);

const rawDocuments = (db: Db, collection: string) =>
  db.collection(collection).find({}, { raw: true, sort: { _id: 1 }, collation: { locale: "simple" } }).toArray() as unknown as Promise<Buffer[]>;

const collectionNames = async (db: Db) =>
  (await db.listCollections({}, { nameOnly: true }).toArray()).map((info) => info.name).sort();

const everyBsonType = () => ({
  _id: new ObjectId(),
  date: new Date("2026-12-14T01:02:03.004Z"),
  beforeEpoch: new Date(-1),
  int: new Int32(5),
  double: new Double(5),
  fraction: new Double(0.1),
  negativeZero: new Double(-0),
  long: Long.fromString("9007199254740993"),
  decimal: Decimal128.fromString("0.10"),
  text: "é   \"quoted\" \\ \n line",
  flag: true,
  nothing: null,
  binary: new Binary(Buffer.from([0, 1, 255]), 0),
  uuid: new UUID(),
  timestamp: new Timestamp({ t: 5, i: 7 }),
  pattern: new BSONRegExp("^a/b$", "im"),
  least: new MinKey(),
  most: new MaxKey(),
  list: [new Int32(1), new Double(2), "3", { nested: new Long(4) }, []],
  embedded: { empty: {}, "dotted.name": new Int32(1), $dollar: "kept" },
});

/** Values at the edges of each type, and keys and strings JSON handles specially. */
const edgeValues = () => ({
  _id: new ObjectId(),
  notANumber: new Double(NaN),
  infinities: [new Double(Infinity), new Double(-Infinity)],
  smallestDouble: new Double(5e-324),
  largestDouble: new Double(1.7976931348623157e308),
  int32Range: [new Int32(-2147483648), new Int32(2147483647)],
  longRange: [Long.fromString("-9223372036854775808"), Long.fromString("9223372036854775807")],
  decimals: [Decimal128.fromString("9.999999999999999999999999999999999E+6144"), Decimal128.fromString("-0"), Decimal128.fromString("NaN"), Decimal128.fromString("1E-6176")],
  dates: [new Date("0001-01-01T00:00:00.000Z"), new Date("1969-12-31T23:59:59.999Z"), new Date(-8.64e15), new Date(8.64e15)],
  binaries: [new Binary(Buffer.alloc(0), 0), new Binary(Buffer.from("0123456789abcdef"), 3), new Binary(Buffer.from("0123456789abcdef"), 5), new Binary(Buffer.from([1]), 0x80)],
  nested: { zeroTimestamp: new Timestamp({ t: 0, i: 0 }), largestTimestamp: new Timestamp({ t: 4294967295, i: 4294967295 }) },
  "": "empty key",
  "ключ": "non-ASCII key",
  text: "nul \u0000 inside, line separator  , paragraph separator  , emoji \u{1F600}",
  emptyText: "",
  deep: { a: [[[{ b: [] }]]] },
});

/** One of every kind of record the app stores, written through its own services, models and stores. */
const seedAppRecords = async () => {
  const models = [
    getAgentActionLogModel(), getAgentRunModel(), getSpawnedAgentModel(), getChangeRequestModel(),
    getClientPipelineRunModel(), getClientModel(), getDesignReviewModel(), getLinearSyncLogModel(),
    getMondaySyncLogModel(), getPolicyGateModel(), getProjectArtifactModel(), getBudgetAlertModel(),
    getProjectModel(), getKnowledgeDocumentModel(), getDepositRequestModel(), getTaskModel(),
    getUatChecklistModel(), getWebhookEventModel(),
  ];
  await Promise.all(models.map((model) => model.init()));

  // The real lead workflow: a Client, its pipeline run, a pending policy gate,
  // audit entries, and the Mastra store's collections with a suspended snapshot.
  const client = await (await getClientService()).create({ tenantId, name: "Sonoran Outdoor Co.", contactEmail: "sonoran@example.test" });
  const input = { tenantId, clientId: client.id, operatorId: "test-operator", runId: randomUUID(), correlationId: randomUUID(), leadScore: 70 };
  const started = await pipeline.executeClientPipelineWorkflow(input);
  expect(started.engineState).toBe("suspended");
  suspended = { clientId: client.id, runId: input.runId, correlationId: input.correlationId, gateId: started.gates[0]!.id, mastraRunId: started.mastraRunId };
  const cold = await (await getClientService()).create({ tenantId, name: "Cold Lead Ltd.", contactEmail: "cold@example.test" });
  await pipeline.executeClientPipelineWorkflow({ tenantId, clientId: cold.id, operatorId: "test-operator", runId: randomUUID(), correlationId: randomUUID(), leadScore: 39 });

  const project = await getProjectModel().create({ tenantId, clientId: client.id, name: "Storefront rebuild", budget: 12000, spend: 9600.5, depositTotal: 1500, creditedDepositSessionIds: ["session-placeholder-1"], timelineStart: "2026-01-05", timelineEnd: "2026-03-31", githubRepo: "example-org/example-repo" });
  const projectId = project._id.toString();
  await getBudgetAlertModel().create({ tenantId, projectId, threshold: 80, spend: 9600.5, budget: 12000 });
  const task = await getTaskModel().create({
    tenantId, projectId, title: "Draft the sitemap", description: "", status: "in_progress", assignee: "Ada Example",
    mondayItemId: "9000001", linearIssueId: "linear-issue-placeholder",
    mondayLinkClaim: { token: randomUUID(), at: new Date("2026-12-01T10:00:00.000Z"), pending: true },
    linearAssignee: { name: "Ada Example", userId: "linear-user-placeholder" },
    statusRevision: 3, mondayStatusRevision: 2, linearStatusRevision: 3,
  });
  const taskId = task._id.toString();
  const gate = await getPolicyGateModel().create({
    tenantId, actionType: "invoice_or_deposit", status: "approved", projectId, requestedBy: "test-operator", decidedBy: "test-operator",
    correlationId: randomUUID(), requestKey: "deposit-request-1", effectRan: true, effectStatus: "succeeded",
    payload: { amount: 1500, note: "Kick-off deposit", nested: { list: [1, 2.5, "three"], when: new Date("2026-12-02T00:00:00.000Z") } },
    effectReference: { provider: "stripe", id: "session-placeholder-1", url: "https://checkout.example.test/session-placeholder-1" },
    decidedAt: new Date("2026-12-02T09:30:00.000Z"),
  });
  // Two gates without a request key: the unique index is partial and must still allow them.
  for (const subject of ["Hello", "Hello again"]) {
    await getPolicyGateModel().create({ tenantId, actionType: "client_email", payload: { to: "sonoran@example.test", subject }, requestedBy: "test-operator", correlationId: randomUUID() });
  }
  await getDepositRequestModel().create({ tenantId, projectId, gateId: gate._id.toString(), sessionId: "session-placeholder-1", url: "https://checkout.example.test/session-placeholder-1", amount: 1500, currency: "usd", expiresAt: new Date("2026-12-03T09:30:00.000Z"), status: "paid" });
  await getWebhookEventModel().create({ provider: "stripe", eventId: "event-placeholder-1", status: "finished", claimId: randomUUID(), attempts: 1, startedAt: new Date("2026-12-02T09:31:00.000Z"), finishedAt: new Date("2026-12-02T09:31:01.000Z") });
  // Whole numbers and fractions together: Mongoose stores the first as int32 and the second as double.
  await getKnowledgeDocumentModel().create({ tenantId, sourceId: "handbook/onboarding", title: "Onboarding handbook", text: "Welcome the Client within one day.", excerpt: "Welcome the Client", url: "https://docs.example.test/onboarding", embedding: Array.from({ length: 64 }, (_, index) => (index % 8 === 0 ? index : Math.sin(index))), embeddingModel: "text-embedding-3-small" });
  await new (getAgentActionLogModel())({ tenantId, agentName: "Project Manager", toolName: "create_task", input: { title: "Draft the sitemap", options: { priority: 2 } }, output: { taskId, ok: true }, status: "success", correlationId: randomUUID(), projectId, taskId }).save();
  await getAgentRunModel().create({ tenantId, projectId, runId: randomUUID(), actorId: "test-operator", fixtureId: "synthetic-brief-v1", modelId: "injected-test-model", state: "completed", taskId, taskTitle: "Draft the sitemap", taskDescription: "Fictional", artifactId: new ObjectId().toString() });
  await getSpawnedAgentModel().create({ tenantId, projectId, specialization: "Accessibility reviewer", justification: "The Client asked for an audit", createdBy: "Project Manager" });
  await getChangeRequestModel().create({ tenantId, projectId, title: "Add a blog", scopeImpact: "Two templates", timelineImpact: "One week", budgetImpact: 1800, status: "approved", createdBy: "test-operator", createdByRole: "agency", agencyApprovedBy: "test-operator", clientApprovedBy: "client-user", decidedAt: new Date("2026-12-04T12:00:00.000Z") });
  await getDesignReviewModel().create({ tenantId, projectId, title: "Home page", assetUrl: "https://assets.example.test/home.png", figmaUrl: "https://www.figma.com/design/placeholderKey/Home", figmaFileKey: "placeholderKey", figmaFileName: "Home", notes: "First pass", annotation: "Move the call to action up", status: "annotated", decidedBy: "client-user", decidedAt: new Date("2026-12-05T12:00:00.000Z") });
  await getLinearSyncLogModel().create({ tenantId, taskId, linearIssueId: "linear-issue-placeholder", direction: "inbound", outcome: "conflict", message: "Linear state has no AgencyOS equivalent", rejectedFields: ["title"], details: { state: "canceled", attempts: 2 } });
  await getMondaySyncLogModel().create({ tenantId, taskId, mondayItemId: "9000001", direction: "outbound", outcome: "success", message: "Status mirrored", details: { column: "status" } });
  await getProjectArtifactModel().create({ tenantId, projectId, kind: "sow", title: "Statement of work", body: "Scope, timeline and budget." });
  await getUatChecklistModel().create({ tenantId, projectId, items: [{ label: "Checkout works", completed: true, completedBy: "client-user", completedAt: new Date("2026-12-06T08:00:00.000Z") }, { label: "Copy approved", completed: false }], signedOffAt: new Date("2026-12-06T09:00:00.000Z"), signedOffBy: "client-user" });
};

/** Records and collections the models cannot produce: the pilot's store, raw BSON types, and index and collection options. */
const seedNativeRecords = async (db: Db) => {
  // The operator pilot keeps this collection in a database of its own; its record shape is what matters here.
  const pilot = mongoPilotStore(db.collection("operator_leads"));
  expect(await pilot.insert(newLead({ id: randomUUID(), name: "Fictional Lead", email: "lead@example.test" }, { userId: "test-operator", tenantId }, "2026-12-07T10:00:00.000Z"))).toBe(true);

  await db.collection("backup_types").insertMany([everyBsonType(), { ...everyBsonType(), _id: "a string id" as never }, { ...everyBsonType(), _id: new Int32(7) as never }, edgeValues()]);
  // A collection name with a dot, and an index on a nested field.
  await db.collection("backup.dotted").insertOne({ a: { b: "nested" } });
  await db.collection("backup.dotted").createIndex({ "a.b": 1 }, { name: "a.b_1" });
  // More than one cursor batch and more than one insert batch.
  await db.collection("backup_bulk").insertMany(Array.from({ length: 1200 }, (_, index) => ({ _id: new Int32(index) as never, body: "x".repeat(200) })));

  await db.createCollection("backup_strict", {
    collation: { locale: "en", strength: 2 },
    validator: { $jsonSchema: { bsonType: "object", required: ["code"] } },
    validationLevel: "strict",
    validationAction: "error",
  });
  const strict = db.collection("backup_strict");
  await strict.createIndexes([
    { key: { code: 1 }, name: "code_unique_sparse", unique: true, sparse: true },
    { key: { label: 1, at: -1 }, name: "label_simple", collation: { locale: "simple" } },
    { key: { expiresAt: 1 }, name: "expires", expireAfterSeconds: 3600 },
    { key: { kind: 1 }, name: "kind_partial_unique", unique: true, partialFilterExpression: { kind: { $exists: true }, at: { $gt: new Date("2026-01-01T00:00:00.000Z") } } },
  ]);
  // Far in the future, so the TTL monitor removes nothing during the test.
  await strict.insertMany([
    { code: "A-1", label: "first", kind: "only", at: new Date("2026-12-01T00:00:00.000Z"), expiresAt: new Date("2999-01-01T00:00:00.000Z") },
    { code: "B-2", label: "second", at: new Date("2026-12-02T00:00:00.000Z"), expiresAt: new Date("2999-01-01T00:00:00.000Z") },
  ]);
};

describe.skipIf(!enabled)("backup and restore against MongoDB (opt-in)", { timeout: 120_000 }, () => {
  beforeAll(async () => {
    scratch = await mkdtemp(path.join(tmpdir(), "agencyos-backup-mongo-test-"));
    directory = path.join(scratch, "backup");
    // The workflow service opens the Mastra store from MONGODB_URI.
    process.env.MONGODB_URI = databaseUri(sourceName);
    await mongoose.connect(databaseUri(sourceName));
    await seedAppRecords();
    const source = await open(sourceName);
    sourceDb = source.db;
    sourceClient = source.client;
    deployment = await describeDeployment(source.client);
    await seedNativeRecords(sourceDb);

    source.commands.length = 0;
    ({ manifestSha256 } = await backupDatabase({ source: mongoSource(sourceDb), deployment, directory }));
    // The backup sent reads only.
    expect([...new Set(source.commands)].sort()).toEqual(READS);
  }, 120_000);

  afterAll(async () => {
    delete process.env.MONGODB_URI;
    await mongoose.disconnect();
    const cleaner = clients[0];
    for (const name of databases) {
      await cleaner?.db(name).dropDatabase().catch(() => undefined);
    }
    await Promise.all(clients.map((client) => client.close().catch(() => undefined)));
    await rm(scratch, { recursive: true, force: true });
  }, 120_000);

  it("covers every collection the app's models, the pilot store and the Mastra store create", async () => {
    const { manifest, problems } = await checkBackupFolder(directory);
    expect(problems).toEqual([]);
    const counts = Object.fromEntries(manifest.collections.map((collection) => [collection.name, collection.documents]));

    expect(counts).toMatchObject({
      agentactionlogs: expect.any(Number), agentruns: 1, budgetalerts: 1, changerequests: 1, clientpipelineruns: 2,
      clients: 2, depositrequests: 1, designreviews: 1, knowledgedocuments: 1, linearsynclogs: 1, mondaysynclogs: 1,
      policygates: 4, projectartifacts: 1, projects: 1, spawnedagents: 1, tasks: 1, uatchecklists: 1, webhookevents: 1,
      operator_leads: 1, backup_types: 4, backup_bulk: 1200, backup_strict: 2, "backup.dotted": 1,
      mastra_workflow_snapshot: expect.any(Number),
    });
    expect(counts.agentactionlogs).toBeGreaterThan(1);
    expect(counts.mastra_workflow_snapshot).toBeGreaterThan(0);
    expect(Object.keys(counts).sort()).toEqual(await collectionNames(sourceDb));
    expect((await stat(directory)).mode & 0o777).toBe(0o700);
  });

  it("restores into an empty database that then equals the source, byte for byte, with its indexes", async () => {
    const target = await openTarget();
    const restored = await restoreDatabase({ db: target.db, deployment, directory });

    expect(restored.manifestSha256).toBe(manifestSha256);
    // Only reads, collection creation, inserts and index builds reached the target.
    expect(RESTORE_COMMANDS).toEqual(expect.arrayContaining([...new Set(target.commands)]));
    expect(await verifyDatabase({ source: mongoSource(target.db), manifest: restored.manifest })).toEqual({ differences: [] });

    // Independent of the tool's own hashes: the same documents, as stored bytes, and the same index definitions.
    const names = await collectionNames(sourceDb);
    expect(await collectionNames(target.db)).toEqual(names);
    for (const name of names) {
      const [before, after] = await Promise.all([rawDocuments(sourceDb, name), rawDocuments(target.db, name)]);
      expect(after.length, name).toBe(before.length);
      expect(Buffer.compare(Buffer.concat(after), Buffer.concat(before)), name).toBe(0);
      const indexes = async (db: Db) => (await db.collection(name).listIndexes().toArray()).sort((left, right) => left.name.localeCompare(right.name));
      expect(await indexes(target.db), name).toEqual(await indexes(sourceDb));
    }
    const options = async (db: Db) => (await db.listCollections({ name: "backup_strict" }, { nameOnly: false }).toArray())[0]!.options;
    expect(await options(target.db)).toEqual(await options(sourceDb));

    // The types the driver hands back are the ones that were stored.
    const typed = await target.db.collection("backup_types").findOne({ _id: { $type: "objectId" } }, { promoteValues: false });
    expect(typed).toMatchObject({ int: new Int32(5), double: new Double(5), long: Long.fromString("9007199254740993"), decimal: Decimal128.fromString("0.10") });
    expect(typed!.date).toBeInstanceOf(Date);
    expect(typed!._id).toBeInstanceOf(ObjectId);
    expect(typed!.binary).toBeInstanceOf(Binary);
    const embedding = (await target.db.collection("knowledgedocuments").findOne({}, { promoteValues: false }))!.embedding as { _bsontype: string }[];
    expect(new Set(embedding.map((value) => value._bsontype))).toEqual(new Set(["Int32", "Double"]));
  });

  it("enforces every unique index after the restore", async () => {
    const target = await openTarget();
    const { manifest } = await restoreDatabase({ db: target.db, deployment, directory });
    const enforced: string[] = [];

    for (const collection of manifest.collections) {
      const restored = target.db.collection(collection.name);
      for (const index of collection.indexes.filter((candidate) => candidate.unique === true)) {
        const fields = Object.keys(index.key);
        const existing = await restored.findOne(Object.fromEntries(fields.map((field) => [field, { $exists: true }])));
        // A copy of a stored document where one exists; otherwise a document made of the indexed fields.
        const duplicate = existing
          ? (({ _id: _unused, ...rest }) => rest)(existing)
          : fields.reduce<Record<string, unknown>>((document, field) => {
              field.split(".").reduce<Record<string, unknown>>((parent, part, depth, parts) => {
                parent[part] = depth === parts.length - 1 ? "duplicate" : ((parent[part] as Record<string, unknown>) ?? {});
                return parent[part] as Record<string, unknown>;
              }, document);
              return document;
            }, {});
        if (!existing) {
          await restored.insertOne({ ...duplicate });
        }
        await expect(restored.insertOne({ ...duplicate }), `${collection.name}.${index.name}`).rejects.toMatchObject({ code: 11000 });
        enforced.push(`${collection.name}.${index.name}`);
      }
    }

    expect(enforced).toEqual(expect.arrayContaining([
      "agentruns.tenantId_1_projectId_1", "agentruns.tenantId_1_runId_1", "budgetalerts.tenantId_1_projectId_1_threshold_1",
      "clientpipelineruns.tenantId_1_clientId_1", "clientpipelineruns.tenantId_1_runId_1", "depositrequests.sessionId_1",
      "depositrequests.tenantId_1_gateId_1", "knowledgedocuments.tenantId_1_sourceId_1", "policygates.tenantId_1_requestKey_1",
      "uatchecklists.tenantId_1_projectId_1", "webhookevents.provider_1_eventId_1", "mastra_workflow_snapshot.workflow_name_1_run_id_1",
      "backup_strict.code_unique_sparse", "backup_strict.kind_partial_unique",
    ]));
    // The partial filter came back too: gates without a request key are still not unique.
    await target.db.collection("policygates").insertMany([{ tenantId }, { tenantId }]);
  });

  it("lets the app carry on from the restored copy", async () => {
    const target = await openTarget();
    await restoreDatabase({ db: target.db, deployment, directory });
    await mongoose.disconnect();
    process.env.MONGODB_URI = databaseUri(target.db.databaseName);
    await mongoose.connect(process.env.MONGODB_URI);
    try {
      const reopened = await pipeline.getClientPipelineWorkflowRun(tenantId, suspended.runId);
      expect(reopened).toMatchObject({ engineState: "suspended", mastraRunId: suspended.mastraRunId });
      expect(reopened!.gates.map((gate) => gate.id)).toEqual([suspended.gateId]);
      expect(await getClientModel().findById(suspended.clientId).lean()).toMatchObject({ tenantId, name: "Sonoran Outdoor Co.", contactEmail: "sonoran@example.test", createdAt: expect.any(Date) });

      // Denying the restored gate and resuming the restored engine snapshot completes the run, with no effect.
      await (await getPolicyGateService()).deny({ tenantId, gateId: suspended.gateId, decidedBy: "test-operator", correlationId: suspended.correlationId });
      const finished = await pipeline.resumeClientPipelineWorkflow(tenantId, suspended.clientId, suspended.runId);
      expect(finished).toMatchObject({ engineState: "success", status: "completed" });
      expect(finished.gates[0]).toMatchObject({ id: suspended.gateId, status: "denied" });
    } finally {
      await mongoose.disconnect();
      process.env.MONGODB_URI = databaseUri(sourceName);
      await mongoose.connect(process.env.MONGODB_URI);
    }
    // The source was not touched by any of it.
    expect((await pipeline.getClientPipelineWorkflowRun(tenantId, suspended.runId))?.engineState).toBe("suspended");
  });

  it("refuses a target that holds documents, or even an empty collection, and leaves it alone", async () => {
    const target = await openTarget();
    const { manifest } = await restoreDatabase({ db: target.db, deployment, directory });
    target.commands.length = 0;

    await expect(restoreDatabase({ db: target.db, deployment, directory })).rejects.toThrow(/already holds documents/);
    expect([...new Set(target.commands)].sort()).toEqual(["find", "listCollections"]);
    expect((await verifyDatabase({ source: mongoSource(target.db), manifest })).differences).toEqual([]);

    const single = await openTarget();
    await single.db.collection("unrelated").insertOne({ note: "one document" });
    await expect(restoreDatabase({ db: single.db, deployment, directory })).rejects.toThrow(/already holds documents/);
    expect(await collectionNames(single.db)).toEqual(["unrelated"]);
    expect(await single.db.collection("unrelated").countDocuments()).toBe(1);

    const placeholder = await openTarget();
    await placeholder.db.createCollection("placeholder");
    const failure = await restoreDatabase({ db: placeholder.db, deployment, directory }).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(BackupError);
    expect((failure as Error).message).toMatch(/already has 1 collection\(s\), though no documents/);
    expect(await collectionNames(placeholder.db)).toEqual(["placeholder"]);
  });

  it("refuses to restore into the database the backup was taken from", async () => {
    const commands: string[] = [];
    const listener = (event: { commandName: string }) => commands.push(event.commandName);
    sourceClient.on("commandStarted", listener);
    try {
      await expect(restoreDatabase({ db: sourceDb, deployment, directory })).rejects.toThrow(/the database this backup was taken from/);
    } finally {
      sourceClient.off("commandStarted", listener);
    }
    expect(commands).toEqual([]);

    // The same refusal when the source is empty, where the emptiness check alone would let it through.
    const blank = await open(`backup_test_${run}_blank`);
    const blankDirectory = path.join(scratch, "blank");
    const { manifest } = await backupDatabase({ source: mongoSource(blank.db), deployment, directory: blankDirectory });
    expect(manifest.totals).toEqual({ collections: 0, documents: 0 });
    await expect(restoreDatabase({ db: blank.db, deployment, directory: blankDirectory })).rejects.toThrow(/the database this backup was taken from/);
    // A connection string that spells the same database another way is recognised too.
    const again = await openRespelled(`backup_test_${run}_blank`);
    await expect(restoreDatabase({ db: again.db, deployment: await describeDeployment(again.client), directory: blankDirectory })).rejects.toThrow(/the database this backup was taken from/);
    const full = await openRespelled(sourceName);
    await expect(restoreDatabase({ db: full.db, deployment: await describeDeployment(full.client), directory })).rejects.toThrow(/the database this backup was taken from/);
    expect(full.commands.filter((command) => !["hello", "isMaster"].includes(command))).toEqual([]);
  });

  it("fails without writing when the target's name differs from an existing database's only in case", async () => {
    const upper = await open(`backup_test_${run}_CASE`);
    await upper.db.collection("held").insertOne({ note: "one document" });
    const lower = await open(`backup_test_${run}_case`);

    await expect(restoreDatabase({ db: lower.db, deployment, directory })).rejects.toMatchObject({ code: 13297 });
    const names = (await lower.client.db("admin").admin().listDatabases({ nameOnly: true })).databases.map((database) => database.name);
    expect(names).toContain(`backup_test_${run}_CASE`);
    expect(names).not.toContain(`backup_test_${run}_case`);
  });

  it("refuses a folder with a tampered file before it writes anything", async () => {
    const tampered = path.join(scratch, "tampered");
    await cp(directory, tampered, { recursive: true });
    const file = path.join(tampered, "clients.ndjson");
    await writeFile(file, (await readFile(file, "utf8")).replace("sonoran@example.test", "someone@example.test"));
    const target = await openTarget();

    await expect(restoreDatabase({ db: target.db, deployment, directory: tampered })).rejects.toThrow(
      /does not match its manifest: clients: its file does not match the hash in the manifest/,
    );
    expect(target.commands).toEqual([]);
    expect(await collectionNames(target.db)).toEqual([]);
  });

  it("notices a restored database that no longer equals the backup", async () => {
    const target = await openTarget();
    const { manifest } = await restoreDatabase({ db: target.db, deployment, directory });

    // The same number as a different BSON type, a dropped unique index, an added document and a new collection.
    await target.db.collection("projects").updateOne({}, { $set: { budget: new Double(12000) } });
    await target.db.collection("webhookevents").dropIndex("provider_1_eventId_1");
    await target.db.collection("tasks").insertOne({ tenantId, title: "Slipped in" });
    await target.db.createCollection("unexpected");

    expect((await verifyDatabase({ source: mongoSource(target.db), manifest })).differences).toEqual([
      "unexpected: in the database, not in the backup",
      "projects: documents differ from the backup",
      "tasks: 2 documents in the database, 1 in the backup",
      "webhookevents: index provider_1_eventId_1 is missing",
    ]);
  });

  it("runs end to end from the command line without printing a connection string", async () => {
    const cliDirectory = path.join(scratch, "cli");
    const target = await openTarget();
    const sourceUri = databaseUri(sourceName);
    const targetUri = databaseUri(target.db.databaseName);
    // Nothing of this process's environment reaches the tool but the path.
    const childEnv = (extra: Record<string, string>): NodeJS.ProcessEnv => ({ NODE_ENV: "test", PATH: process.env.PATH ?? "", ...extra });
    const cli = async (command: string, env: Record<string, string>) => {
      const { stdout, stderr } = await promisify(execFile)(process.execPath, ["scripts/backup/run.mjs", command, cliDirectory], { env: childEnv(env) });
      expect(stderr).toBe("");
      expect(stdout).not.toMatch(/mongodb:\/\/|127\.0\.0\.1|localhost/);
      return stdout;
    };

    const backedUp = await cli("backup", { AGENCYOS_BACKUP_SOURCE_URI: sourceUri });
    expect(backedUp).toContain(`Backing up database "${sourceName}"`);
    expect(backedUp).toMatch(/Backup id \(sha256 of manifest\.json\): [0-9a-f]{64}/);
    expect(await cli("check", {})).toContain("The folder matches its manifest");
    expect(await cli("restore", { AGENCYOS_RESTORE_TARGET_URI: targetUri })).toMatch(/Restored and verified: \d+ collections, \d+ documents, \d+ indexes besides _id\./);
    expect(await cli("verify", { AGENCYOS_RESTORE_TARGET_URI: targetUri })).toContain(`Database "${target.db.databaseName}" equals backup`);

    // A second restore into the now full database fails with exit code 1 and a plain reason.
    const second = await promisify(execFile)(process.execPath, ["scripts/backup/run.mjs", "restore", cliDirectory], {
      env: childEnv({ AGENCYOS_RESTORE_TARGET_URI: targetUri }),
    }).catch((error: { code: number; stdout: string }) => error);
    expect(second).toMatchObject({ code: 1 });
    expect((second as { stdout: string }).stdout).toMatch(/Failed: The target database already holds documents/);
    // Verifying the source itself against the backup passes: nothing changed it.
    expect(await cli("verify", { AGENCYOS_RESTORE_TARGET_URI: sourceUri })).toContain(`Database "${sourceName}" equals backup`);
  });
});
