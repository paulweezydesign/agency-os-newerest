import { chmod, mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import mongoose from "mongoose";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  BackupError,
  backupDatabase,
  checkBackupFolder,
  collectionFileName,
  databaseNameFromUri,
  decodeLine,
  describeError,
  encodeDocument,
  openDatabase,
  readManifest,
  restoreDatabase,
  verifyDatabase,
} from "../../../scripts/backup/lib.mjs";
import { runCli } from "../../../scripts/backup/cli.mjs";

const { BSON } = mongoose.mongo;
const { Binary, BSONRegExp, Decimal128, Double, Int32, Long, MaxKey, MinKey, ObjectId, Timestamp, UUID } = BSON;

type FakeCollection = {
  documents: Record<string, unknown>[];
  indexes?: Record<string, unknown>[];
  options?: Record<string, unknown>;
  type?: string;
};

/** The read side of a database, from memory. `reads` counts document scans per collection. */
const fakeSource = (collections: Record<string, FakeCollection>) => {
  const reads: Record<string, number> = {};
  return {
    reads,
    collections,
    database: "fake_source_test",
    listCollections: async () =>
      Object.entries(collections).map(([name, collection]) => ({
        name,
        type: collection.type ?? "collection",
        options: collection.options ?? {},
      })),
    listIndexes: async (name: string) => [
      { v: 2, key: { _id: 1 }, name: "_id_" },
      ...(collections[name]!.indexes ?? []),
    ],
    documents: async function* (name: string) {
      reads[name] = (reads[name] ?? 0) + 1;
      for (const document of collections[name]!.documents) {
        yield BSON.serialize(document);
      }
    },
  };
};

const deployment = "a".repeat(64);

const everyType = () => ({
  _id: new ObjectId("6b1f89e3e26c1b63dea60263"),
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
  uuid: new UUID("6d641d2a-b147-451c-8a19-42ee1fcd5e0a"),
  timestamp: new Timestamp({ t: 5, i: 7 }),
  pattern: new BSONRegExp("^a/b$", "im"),
  least: new MinKey(),
  most: new MaxKey(),
  list: [new Int32(1), new Double(2), "3", { nested: new Long(4) }, []],
  embedded: { empty: {}, "dotted.name": new Int32(1), $dollar: "kept" },
});

const sampleCollections = (): Record<string, FakeCollection> => ({
  clients: {
    documents: [
      { _id: new ObjectId("6b1f89e3e26c1b63dea60001"), tenantId: "tenant-a", name: "Sonoran Outdoor Co.", contactEmail: "sonoran@example.test", leadScore: new Int32(70) },
      { _id: new ObjectId("6b1f89e3e26c1b63dea60002"), tenantId: "tenant-a", name: "Second Client", leadScore: new Double(12.5) },
    ],
    indexes: [{ v: 2, key: { tenantId: 1, _id: 1 }, name: "tenantId_1__id_1" }],
  },
  policygates: {
    documents: [{ _id: new ObjectId("6b1f89e3e26c1b63dea60003"), tenantId: "tenant-a", requestKey: "key-1" }],
    indexes: [
      {
        v: 2,
        key: { tenantId: 1, requestKey: 1 },
        name: "tenantId_1_requestKey_1",
        unique: true,
        partialFilterExpression: { requestKey: { $type: "string" } },
      },
    ],
  },
  types: { documents: [everyType()] },
  empty: { documents: [] },
});

let parent: string;
let directory: string;

beforeEach(async () => {
  parent = await mkdtemp(path.join(tmpdir(), "agencyos-backup-test-"));
  directory = path.join(parent, "nested", "backup");
});

afterEach(async () => {
  await rm(parent, { recursive: true, force: true });
});

const backup = (source: ReturnType<typeof fakeSource>) =>
  backupDatabase({ source, deployment, directory, now: new Date("2026-12-14T00:00:00.000Z") });

const lines = async (collection: string) =>
  (await readFile(path.join(directory, collectionFileName(collection)), "utf8")).split("\n").filter(Boolean);

describe("backupDatabase", () => {
  it("writes one file per collection and a manifest with counts, hashes, options and indexes", async () => {
    const { manifest, manifestSha256 } = await backup(fakeSource(sampleCollections()));

    expect(manifest).toMatchObject({
      format: "agencyos-logical-backup",
      formatVersion: 1,
      createdAt: "2026-12-14T00:00:00.000Z",
      source: { database: "fake_source_test", deployment },
      totals: { collections: 4, documents: 4 },
      skipped: [],
    });
    expect(manifest.collections.map((collection) => [collection.name, collection.documents])).toEqual([
      ["clients", 2],
      ["empty", 0],
      ["policygates", 1],
      ["types", 1],
    ]);
    const gates = manifest.collections.find((collection) => collection.name === "policygates");
    expect(gates?.indexes).toEqual([
      { key: { _id: 1 }, name: "_id_" },
      {
        key: { tenantId: 1, requestKey: 1 },
        name: "tenantId_1_requestKey_1",
        unique: true,
        partialFilterExpression: { requestKey: { $type: "string" } },
      },
    ]);
    expect(manifestSha256).toMatch(/^[0-9a-f]{64}$/);
    expect((await readdir(directory)).sort()).toEqual(
      ["clients.ndjson", "empty.ndjson", "manifest.json", "policygates.ndjson", "types.ndjson"].sort(),
    );

    const checked = await checkBackupFolder(directory);
    expect(checked.problems).toEqual([]);
    expect(checked.manifestSha256).toBe(manifestSha256);
    expect(checked.manifest).toEqual(manifest);
  });

  it.skipIf(process.platform === "win32")("creates the folder and its files for the owner only", async () => {
    await backup(fakeSource(sampleCollections()));

    expect((await stat(directory)).mode & 0o777).toBe(0o700);
    expect((await stat(path.dirname(directory))).mode & 0o077).toBe(0);
    for (const file of await readdir(directory)) {
      expect((await stat(path.join(directory, file))).mode & 0o777).toBe(0o600);
    }
  });

  it("keeps every BSON type in canonical Extended JSON, byte for byte", async () => {
    await backup(fakeSource(sampleCollections()));

    const [line] = await lines("types");
    expect(Buffer.compare(decodeLine(line!), BSON.serialize(everyType()))).toBe(0);
    const stored = JSON.parse(line!);
    expect(stored).toMatchObject({
      _id: { $oid: "6b1f89e3e26c1b63dea60263" },
      date: { $date: { $numberLong: "1797210123004" } },
      int: { $numberInt: "5" },
      double: { $numberDouble: "5.0" },
      negativeZero: { $numberDouble: "-0.0" },
      long: { $numberLong: "9007199254740993" },
      decimal: { $numberDecimal: "0.10" },
      binary: { $binary: { base64: "AAH/", subType: "00" } },
      uuid: { $binary: { subType: "04" } },
      timestamp: { $timestamp: { t: 5, i: 7 } },
      pattern: { $regularExpression: { pattern: "^a/b$", options: "im" } },
      least: { $minKey: 1 },
      most: { $maxKey: 1 },
    });
    // An integer and a double of the same value stay different in the file.
    const [first, second] = await lines("clients");
    expect(JSON.parse(first!).leadScore).toEqual({ $numberInt: "70" });
    expect(JSON.parse(second!).leadScore).toEqual({ $numberDouble: "12.5" });
  });

  it("reads every collection twice and nothing else from the source", async () => {
    const source = fakeSource(sampleCollections());
    await backup(source);

    expect(source.reads).toEqual({ clients: 2, empty: 2, policygates: 2, types: 2 });
  });

  it("copies a collection larger than one write buffer", async () => {
    const documents = Array.from({ length: 3000 }, (_, index) => ({
      _id: new Int32(index),
      body: "x".repeat(600),
    }));
    const { manifest } = await backup(fakeSource({ big: { documents } }));

    expect(manifest.totals.documents).toBe(3000);
    expect((await checkBackupFolder(directory)).problems).toEqual([]);
  });

  it("refuses a folder that already exists and leaves it as it was", async () => {
    await mkdir(directory, { recursive: true });
    await writeFile(path.join(directory, "keep.txt"), "mine");

    await expect(backup(fakeSource(sampleCollections()))).rejects.toThrow(/already exists/);
    expect(await readdir(directory)).toEqual(["keep.txt"]);
  });

  it("fails and removes the folder when a document changes while it runs", async () => {
    const source = fakeSource(sampleCollections());
    const read = source.documents;
    source.documents = async function* (name: string) {
      if (name === "clients" && source.reads.clients === 1) {
        source.collections.clients!.documents[0]!.name = "Renamed meanwhile";
      }
      yield* read(name);
    };

    await expect(backup(source)).rejects.toThrow(/changed while the backup ran/);
    await expect(stat(directory)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("fails and removes the folder when a collection or an index appears while it runs", async () => {
    for (const change of [
      (collections: Record<string, FakeCollection>) => {
        collections.late = { documents: [] };
      },
      (collections: Record<string, FakeCollection>) => {
        collections.clients!.indexes!.push({ v: 2, key: { name: 1 }, name: "name_1" });
      },
    ]) {
      const source = fakeSource(sampleCollections());
      const read = source.documents;
      let changed = false;
      source.documents = async function* (name: string) {
        yield* read(name);
        if (!changed) {
          changed = true;
          change(source.collections);
        }
      };

      await expect(backup(source)).rejects.toThrow(/changed while the backup ran/);
      await expect(stat(directory)).rejects.toMatchObject({ code: "ENOENT" });
    }
  });

  it("fails, names only the collection and removes the folder for a document Extended JSON cannot reproduce", async () => {
    for (const odd of [
      // Number-like field names out of numeric order: JavaScript would reorder them.
      new Map<string, unknown>([["_id", new Int32(1)], ["payload", new Map([["b", "private-b"], ["2", "private-2"], ["1", "private-1"]])]]),
      // A stored document that looks like an Extended JSON wrapper.
      { _id: new Int32(1), payload: { $numberLong: "12" } },
    ]) {
      const source = fakeSource({ odd: { documents: [odd as Record<string, unknown>] } });

      const failure = await backup(source).catch((error: unknown) => error);
      expect(failure).toBeInstanceOf(BackupError);
      expect((failure as Error).message).toMatch(/^Collection "odd" holds a document that Extended JSON cannot reproduce exactly/);
      expect((failure as Error).message).not.toMatch(/private|\$numberLong/);
      await expect(stat(directory)).rejects.toMatchObject({ code: "ENOENT" });
    }
  });

  it("refuses what it cannot copy before it creates the folder", async () => {
    const cases: [Record<string, FakeCollection>, RegExp][] = [
      [{ report: { documents: [], type: "view", options: { viewOn: "clients", pipeline: [] } } }, /"report" is not an ordinary collection/],
      [{ series: { documents: [], type: "timeseries", options: { timeseries: { timeField: "at" } } } }, /"series" is not an ordinary collection/],
      [{ log: { documents: [], options: { capped: true, size: 4096 } } }, /"log" is not an ordinary collection \(options: capped, size\)/],
      [{ notes: { documents: [], indexes: [{ v: 2, key: { _fts: "text", _ftsx: 1 }, name: "body_text", weights: { body: 1 } }] } }, /"notes" has a text index/],
      [{ grid: { documents: [], indexes: [{ v: 2, key: { "0": 1 }, name: "0_1" }] } }, /whole number/],
    ];
    for (const [collections, message] of cases) {
      await expect(backup(fakeSource(collections))).rejects.toThrow(message);
      await expect(stat(directory)).rejects.toMatchObject({ code: "ENOENT" });
    }
  });

  it("skips system collections and says so in the manifest", async () => {
    const { manifest } = await backup(
      fakeSource({ ...sampleCollections(), "system.profile": { documents: [{ _id: 1 }], options: { capped: true, size: 1024 } } }),
    );

    expect(manifest.skipped).toEqual([{ name: "system.profile", reason: "system collection" }]);
    expect(manifest.collections.map((collection) => collection.name)).not.toContain("system.profile");
  });

  it("copies the collection options it knows", async () => {
    const options = {
      collation: { locale: "en", strength: 2 },
      validator: { $jsonSchema: { required: ["tenantId"] } },
      validationLevel: "strict",
      validationAction: "error",
    };
    const { manifest } = await backup(fakeSource({ strict: { documents: [], options } }));

    expect(manifest.collections[0]?.options).toEqual(options);
  });
});

describe("checkBackupFolder", () => {
  const edit = async (file: string, change: (text: string) => string) => {
    const target = path.join(directory, file);
    await writeFile(target, change(await readFile(target, "utf8")));
  };

  beforeEach(async () => {
    await backup(fakeSource(sampleCollections()));
  });

  it("reports a changed value in a file", async () => {
    await edit("clients.ndjson", (text) => text.replace("sonoran@example.test", "someone@example.test"));

    expect((await checkBackupFolder(directory)).problems).toEqual([
      "clients: its file does not match the hash in the manifest",
      "clients: its documents do not match the content hash in the manifest",
    ]);
  });

  it("reports a changed type in a file", async () => {
    await edit("clients.ndjson", (text) => text.replace('{"$numberInt":"70"}', '{"$numberDouble":"70.0"}'));

    expect((await checkBackupFolder(directory)).problems).toContain(
      "clients: its documents do not match the content hash in the manifest",
    );
  });

  it("reports a removed line, a line that is not a document and a missing file", async () => {
    await edit("clients.ndjson", (text) => `${text.split("\n")[0]}\n`);
    await edit("types.ndjson", () => "not a document\n");
    await rm(path.join(directory, "policygates.ndjson"));

    expect((await checkBackupFolder(directory)).problems).toEqual([
      "clients: its file does not match the hash in the manifest",
      "clients: 1 documents in its file, 2 in the manifest",
      "clients: its documents do not match the content hash in the manifest",
      "policygates: its file is missing",
      "types: its file has a line that is not a document",
    ]);
  });

  it("refuses a manifest that was edited to point outside the folder, or is not this tool's", async () => {
    const original = await readFile(path.join(directory, "manifest.json"), "utf8");
    const edits: [(manifest: Record<string, any>) => void, RegExp][] = [
      [(manifest) => { manifest.collections[0].file = "../../outside.ndjson"; }, /unexpected file name/],
      [(manifest) => { manifest.format = "something-else"; }, /wrong format/],
      [(manifest) => { manifest.formatVersion = 2; }, /unknown format version/],
      [(manifest) => { manifest.collections.push(manifest.collections[0]); }, /listed twice/],
      [(manifest) => { manifest.collections[0].documents = -1; }, /count or hashes/],
      [(manifest) => { manifest.collections[0].contentSha256 = "abc"; }, /count or hashes/],
      [(manifest) => { manifest.collections[0].options = { capped: true }; }, /unexpected options/],
      [(manifest) => { manifest.collections[0].name = "system.users"; }, /usable name/],
      [(manifest) => { delete manifest.source; }, /no source/],
      [(manifest) => { delete manifest.skipped; }, /no list of skipped collections/],
      [(manifest) => { manifest.totals.documents += 1; }, /totals that do not match/],
      [(manifest) => { manifest.totals.collections = 5; }, /totals that do not match/],
      [(manifest) => { manifest.collections.pop(); }, /totals that do not match/],
    ];
    for (const [change, message] of edits) {
      const manifest = JSON.parse(original);
      change(manifest);
      await writeFile(path.join(directory, "manifest.json"), JSON.stringify(manifest));
      await expect(checkBackupFolder(directory)).rejects.toThrow(message);
    }
    await writeFile(path.join(directory, "manifest.json"), "{ not json");
    await expect(readManifest(directory)).rejects.toThrow(/not JSON/);
  });

  it("reports a file the manifest does not list", async () => {
    await writeFile(path.join(directory, "late.ndjson"), '{"_id":{"$numberInt":"1"}}\n');

    expect((await checkBackupFolder(directory)).problems).toEqual(["late.ndjson: in the folder, not in the manifest"]);
  });

  it("reports a collection whose entry was removed from the manifest", async () => {
    const manifest = JSON.parse(await readFile(path.join(directory, "manifest.json"), "utf8"));
    const [removed] = manifest.collections.splice(-1, 1);
    manifest.totals = { collections: manifest.totals.collections - 1, documents: manifest.totals.documents - removed.documents };
    await writeFile(path.join(directory, "manifest.json"), JSON.stringify(manifest));

    expect((await checkBackupFolder(directory)).problems).toEqual(["types.ndjson: in the folder, not in the manifest"]);
  });

  it("refuses a folder without a manifest", async () => {
    await rm(path.join(directory, "manifest.json"));

    await expect(checkBackupFolder(directory)).rejects.toThrow(/no manifest\.json/);
  });

  it("gives an edited manifest a different identity", async () => {
    const before = (await readManifest(directory)).manifestSha256;
    await edit("manifest.json", (text) => text.replace("2026-12-14T00:00:00.000Z", "2026-12-15T00:00:00.000Z"));

    expect((await readManifest(directory)).manifestSha256).not.toBe(before);
  });
});

describe("verifyDatabase", () => {
  const manifestOf = async (collections: Record<string, FakeCollection>) => (await backup(fakeSource(collections))).manifest;

  it("finds no difference in the database the backup was taken from", async () => {
    const manifest = await manifestOf(sampleCollections());

    expect(await verifyDatabase({ source: fakeSource(sampleCollections()), manifest })).toEqual({ differences: [] });
  });

  it("names each difference without any document content", async () => {
    const manifest = await manifestOf(sampleCollections());
    const changed = sampleCollections();
    // Same number, different BSON type.
    changed.clients!.documents[0]!.leadScore = new Double(70);
    changed.policygates!.indexes = [{ v: 2, key: { tenantId: 1, requestKey: 1 }, name: "tenantId_1_requestKey_1" }];
    changed.types!.documents.push({ _id: new Int32(2) });
    changed.types!.indexes = [{ v: 2, key: { text: 1 }, name: "text_1" }];
    changed.empty!.options = { validator: { tenantId: { $exists: true } } };
    changed.extra = { documents: [] };
    delete changed.clients!.indexes;

    expect((await verifyDatabase({ source: fakeSource(changed), manifest })).differences).toEqual([
      "extra: in the database, not in the backup",
      "clients: index tenantId_1__id_1 is missing",
      "clients: documents differ from the backup",
      "empty: collection options differ",
      "policygates: index tenantId_1_requestKey_1 differs",
      "types: index text_1 is not in the backup",
      "types: 2 documents in the database, 1 in the backup",
    ]);
  });

  it("reports a collection the database lacks", async () => {
    const manifest = await manifestOf(sampleCollections());
    const remaining = sampleCollections();
    delete remaining.types;

    expect((await verifyDatabase({ source: fakeSource(remaining), manifest })).differences).toEqual([
      "types: in the backup, not in the database",
    ]);
  });
});

/** The write side of a database as restoreDatabase uses it, in memory. */
const memoryDatabase = (hooks: { onCreate?: (name: string) => Promise<void>; onInsert?: (name: string, documents: Buffer[]) => Buffer[] } = {}) => {
  const store = new Map<string, { options: Record<string, unknown>; documents: Buffer[]; indexes: Record<string, unknown>[] }>();
  const held = (name: string) => store.get(name)!;
  return {
    store,
    databaseName: "memory_target_test",
    listCollections: () => ({
      toArray: async () => [...store].map(([name, collection]) => ({ name, type: "collection", options: collection.options })),
    }),
    createCollection: async (name: string, options: Record<string, unknown>) => {
      await hooks.onCreate?.(name);
      store.set(name, { options: { ...options }, documents: [], indexes: [{ v: 2, key: { _id: 1 }, name: "_id_" }] });
    },
    collection: (name: string) => ({
      findOne: async () => store.get(name)?.documents[0] ?? null,
      insertMany: async (documents: Record<string, unknown>[]) => {
        const bytes = documents.map((document) => Buffer.from(BSON.serialize(document)));
        held(name).documents.push(...(hooks.onInsert?.(name, bytes) ?? bytes));
      },
      createIndexes: async (indexes: Record<string, unknown>[]) => {
        held(name).indexes.push(...indexes.map((index) => ({ v: 2, ...index })));
      },
      listIndexes: () => ({ toArray: async () => held(name).indexes }),
      find: () => (async function* () {
        yield* held(name).documents;
      })(),
    }),
  };
};

describe("restoreDatabase", () => {
  beforeEach(async () => {
    await backup(fakeSource(sampleCollections()));
  });

  it("restores a folder into an empty database and checks the result", async () => {
    const target = memoryDatabase();

    await expect(restoreDatabase({ db: target as never, deployment, directory })).resolves.toMatchObject({ manifest: { totals: { documents: 4 } } });
    expect([...target.store.keys()].sort()).toEqual(["clients", "empty", "policygates", "types"]);
  });

  it("fails when the database does not end up equal to the backup", async () => {
    const target = memoryDatabase({ onInsert: (name, documents) => (name === "clients" ? documents.slice(0, -1) : documents) });

    await expect(restoreDatabase({ db: target as never, deployment, directory })).rejects.toThrow(
      "The restored database does not equal the backup: clients: 1 documents in the database, 2 in the backup.",
    );
  });

  it("fails when a file changes after the folder was checked", async () => {
    const target = memoryDatabase({
      onCreate: async (name) => {
        if (name === "clients") {
          const file = path.join(directory, "types.ndjson");
          await writeFile(file, (await readFile(file, "utf8")).replace('"kept"', '"edited"'));
        }
      },
    });

    await expect(restoreDatabase({ db: target as never, deployment, directory })).rejects.toThrow(
      /^The backup folder changed during the restore: types: its file does not match the hash in the manifest/,
    );
  });
});

describe("encodeDocument", () => {
  it("round-trips a document exactly and flags one it cannot", () => {
    const exact = encodeDocument(BSON.serialize(everyType()));
    expect(exact.exact).toBe(true);
    expect(exact.line).not.toContain("\n");

    expect(encodeDocument(BSON.serialize({ _id: 1, at: { $date: "not a date" } })).exact).toBe(false);
    expect(encodeDocument(BSON.serialize({ _id: 1, id: { $oid: "short" } })).exact).toBe(false);
  });
});

describe("collectionFileName", () => {
  it("keeps plain names readable and encodes everything else", () => {
    expect(collectionFileName("mastra_workflow_snapshot")).toBe("mastra_workflow_snapshot.ndjson");
    expect(collectionFileName("operator-leads")).toBe("operator-leads.ndjson");
    expect(collectionFileName("../../etc/passwd")).toBe("%2E%2E%2F%2E%2E%2Fetc%2Fpasswd.ndjson");
    expect(collectionFileName("a.b c")).toBe("a%2Eb%20c.ndjson");
    expect(collectionFileName("é")).toBe("%C3%A9.ndjson");
    expect(collectionFileName("x".repeat(250))).toMatch(/^[0-9a-f]{64}\.ndjson$/);
  });
});

describe("connection strings", () => {
  const secret = "test-token";

  it("reads the database name the connection string gives after its hosts", () => {
    expect(databaseNameFromUri("mongodb://127.0.0.1:27017/agencyos")).toBe("agencyos");
    expect(databaseNameFromUri(`mongodb+srv://user:${secret}@cluster.example.test/agencyos_pilot_a?retryWrites=true`)).toBe("agencyos_pilot_a");
    expect(databaseNameFromUri("mongodb://a.example.test:27017,b.example.test:27017/app%2Done?replicaSet=rs0")).toBe("app-one");
  });

  it("refuses a connection string without a database, without repeating it", () => {
    for (const uri of [
      `mongodb+srv://user:${secret}@cluster.example.test/`,
      `mongodb+srv://user:${secret}@cluster.example.test/?retryWrites=true`,
      `mongodb://user:${secret}@cluster.example.test`,
      `postgres://user:${secret}@cluster.example.test/db`,
      "",
      // Names MongoDB does not allow, such as one left with a trailing slash.
      `mongodb+srv://user:${secret}@cluster.example.test/agencyos/`,
      `mongodb+srv://user:${secret}@cluster.example.test/agencyos/?retryWrites=true`,
      `mongodb://user:${secret}@cluster.example.test//agencyos`,
      `mongodb://user:${secret}@cluster.example.test/agency.os`,
      `mongodb://user:${secret}@cluster.example.test/agency%20os`,
      `mongodb://user:${secret}@cluster.example.test/${"a".repeat(64)}`,
    ]) {
      const failure = (() => {
        try {
          databaseNameFromUri(uri);
        } catch (error) {
          return error as Error;
        }
      })();
      expect(failure).toBeInstanceOf(BackupError);
      expect(failure!.message).not.toContain(secret);
      expect(failure!.message).not.toContain("cluster.example.test");
    }
  });

  it("requires the environment variable and names it", async () => {
    await expect(openDatabase("AGENCYOS_BACKUP_SOURCE_URI", {})).rejects.toThrow(
      /^Set AGENCYOS_BACKUP_SOURCE_URI to the connection string/,
    );
  });

  it("describes a driver error by its class and code only", () => {
    const parseError = new mongoose.mongo.MongoParseError(`Invalid connection string mongodb://user:${secret}@cluster.example.test`);
    expect(describeError(parseError)).toBe("MongoParseError");
    const serverError = new mongoose.mongo.MongoServerError({ message: `Authentication failed for user:${secret}`, code: 18 });
    expect(describeError(serverError)).toBe("MongoServerError (code 18)");

    const withCode = Object.assign(new Error(`E11000 duplicate key ${secret}`), { code: 11000 });
    expect(describeError(withCode)).toBe("Error (code 11000)");
    expect(describeError(Object.assign(new Error("x"), { code: `mongodb://user:${secret}@host` }))).toBe("Error");
    expect(describeError(new BackupError("The backup folder already exists."))).toBe("The backup folder already exists.");
    expect(describeError(secret)).toBe("an unknown failure");
  });
});

describe("runCli", () => {
  const secret = "test-token";
  const run = async (args: string[], env: Record<string, string> = {}) => {
    const output: string[] = [];
    const code = await runCli(args, env, (line: string) => output.push(line));
    return { code, output: output.join("\n") };
  };

  it("refuses a connection string given as an argument and does not repeat it", async () => {
    const uri = `mongodb+srv://user:${secret}@cluster.example.test/agencyos`;
    for (const args of [["backup", uri], ["restore", directory, uri], [uri]]) {
      const { code, output } = await run(args);
      expect(code).toBe(2);
      expect(output).toMatch(/connection string was given as an argument/);
      expect(output).not.toContain(secret);
      expect(output).not.toContain("cluster.example.test");
    }
  });

  it("prints the usage for anything else it does not understand", async () => {
    for (const args of [[], ["backup"], ["drop", directory], ["backup", directory, "extra"], ["constructor", directory]]) {
      const { code, output } = await run(args);
      expect(code).toBe(2);
      expect(output).toMatch(/^Usage: node scripts\/backup\/run\.mjs/);
    }
  });

  it("fails without the environment variable, before touching the folder", async () => {
    const { code, output } = await run(["backup", directory]);

    expect(code).toBe(1);
    expect(output).toBe("Failed: Set AGENCYOS_BACKUP_SOURCE_URI to the connection string. It is read from the environment only.");
    await expect(stat(directory)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("prints only the error class when the database cannot be reached", async () => {
    // Port 1 on loopback refuses at once; nothing listens there.
    const uri = `mongodb://user:${secret}@127.0.0.1:1/agencyos_unreachable_test?serverSelectionTimeoutMS=300`;
    for (const [command, variable] of [["backup", "AGENCYOS_BACKUP_SOURCE_URI"], ["restore", "AGENCYOS_RESTORE_TARGET_URI"], ["verify", "AGENCYOS_RESTORE_TARGET_URI"]]) {
      const { code, output } = await run([command!, directory], { [variable!]: uri });
      expect(code).toBe(1);
      expect(output).toBe("Failed: MongoServerSelectionError");
    }
    await expect(stat(directory)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("checks a folder without any database", async () => {
    const { manifestSha256 } = await backup(fakeSource(sampleCollections()));

    const good = await run(["check", directory]);
    expect(good.code).toBe(0);
    expect(good.output).toContain(`backup ${manifestSha256} of database "fake_source_test", taken 2026-12-14T00:00:00.000Z`);
    expect(good.output).toContain("4 collections, 4 documents.");

    await chmod(path.join(directory, "clients.ndjson"), 0o600);
    await writeFile(path.join(directory, "clients.ndjson"), "");
    const bad = await run(["check", directory]);
    expect(bad.code).toBe(1);
    expect(bad.output).toMatch(/^Failed: The backup folder does not match its manifest: clients: /);
  });
});
