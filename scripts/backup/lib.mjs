import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { chmod, mkdir, open, readFile, readdir, rm, stat } from "node:fs/promises";
import path from "node:path";
import mongoose from "mongoose";

// The MongoDB driver the app already runs on, reached through Mongoose so the
// tool adds no dependency of its own.
const { BSON, MongoClient } = mongoose.mongo;
const { EJSON } = BSON;

export const BACKUP_FORMAT = "agencyos-logical-backup";
export const BACKUP_FORMAT_VERSION = 1;
export const MANIFEST_FILE = "manifest.json";
export const SOURCE_URI_VARIABLE = "AGENCYOS_BACKUP_SOURCE_URI";
export const TARGET_URI_VARIABLE = "AGENCYOS_RESTORE_TARGET_URI";

/**
 * @typedef {{ name: string, key: Record<string, unknown>, unique?: boolean, [option: string]: unknown }} BackupIndex
 * @typedef {{ name: string, file: string, documents: number, contentSha256: string, fileSha256: string, options: Record<string, unknown>, indexes: BackupIndex[] }} BackupCollection
 * @typedef {{ format: string, formatVersion: number, createdAt: string, source: { database: string, deployment: string }, totals: { collections: number, documents: number }, collections: BackupCollection[], skipped: { name: string, reason: string }[] }} BackupManifest
 */

/** A failure whose message this tool wrote itself, so it is safe to print. */
export class BackupError extends Error {
  name = "BackupError";
}

// Leave every BSON value in its wrapper class, so a double stays a double and
// a 64-bit integer stays one. By default the driver promotes BSON values to
// the closest JavaScript type, which turns all three into a number:
// https://mongodb.github.io/node-mongodb-native/7.0/interfaces/BSONSerializeOptions.html
const RAW_READ = {
  promoteValues: false,
  promoteLongs: false,
  promoteBuffers: false,
  bsonRegExp: true,
};

// Canonical mode keeps the type of every value, at the cost of readability:
// https://www.mongodb.com/docs/manual/reference/mongodb-extended-json/
const CANONICAL = { relaxed: false };

const COPIED_COLLECTION_OPTIONS = [
  "collation",
  "validationAction",
  "validationLevel",
  "validator",
];
const IGNORED_INDEX_FIELDS = ["background", "ns", "v"];
const INSERT_BATCH_DOCUMENTS = 500;
const INSERT_BATCH_BYTES = 4 * 1024 * 1024;
const WRITE_BUFFER_BYTES = 1024 * 1024;
const SHA256 = /^[0-9a-f]{64}$/;

const sha256 = () => createHash("sha256");

/**
 * What may be printed about a failure. A driver error's message can carry a
 * host name or part of a connection string, so only its class and code are
 * reported; this tool's own messages are printed as written.
 */
export const describeError = (error) => {
  if (error instanceof BackupError) {
    return error.message;
  }
  if (!(error instanceof Error)) {
    return "an unknown failure";
  }
  const { code } = error;
  const suffix =
    typeof code === "number" || (typeof code === "string" && /^[A-Z0-9_]+$/.test(code))
      ? ` (code ${code})`
      : "";
  return `${error.constructor.name}${suffix}`;
};

/**
 * The database a connection string names after its hosts. The driver falls
 * back to "test" when none is named, which is never what a backup means.
 */
export const databaseNameFromUri = (uri) => {
  const match = /^mongodb(?:\+srv)?:\/\/[^/?]+\/([^?]+)/.exec(uri ?? "");
  let name = "";
  try {
    name = match ? decodeURIComponent(match[1]) : "";
  } catch {
    name = "";
  }
  if (!name) {
    throw new BackupError(
      "The connection string must name the database after the host: mongodb…/<database>",
    );
  }
  // https://www.mongodb.com/docs/manual/reference/limits/#naming-restrictions
  if (/[/\\. "$\0]/.test(name) || Buffer.byteLength(name, "utf8") >= 64) {
    throw new BackupError(
      "The database named in the connection string is not a valid MongoDB database name. Check the part after the host, for example a trailing slash.",
    );
  }
  return name;
};

/**
 * Reads one connection string from the environment and opens its database.
 * @param {string} variable
 * @param {Record<string, string | undefined>} [env]
 * @param {import("mongoose").mongo.MongoClientOptions} [clientOptions]
 */
export const openDatabase = async (variable, env = process.env, clientOptions = {}) => {
  const uri = env[variable];
  if (!uri) {
    throw new BackupError(`Set ${variable} to the connection string. It is read from the environment only.`);
  }
  const name = databaseNameFromUri(uri);
  const client = new MongoClient(uri, { appName: "agencyos-backup", ...clientOptions });
  try {
    await client.connect();
  } catch (error) {
    await client.close().catch(() => undefined);
    throw error;
  }
  return { client, db: client.db(name) };
};

/**
 * A fingerprint of the deployment a client is connected to: the replica set's
 * name and members as the server reports them, or the hosts the client was
 * given when the server is not a replica set member. It tells two connection
 * strings for one deployment apart from two deployments; it holds no secret.
 * https://www.mongodb.com/docs/manual/reference/command/hello/
 */
export const describeDeployment = async (client) => {
  const hello = await client.db("admin").command({ hello: 1 });
  const members = hello.setName
    ? [hello.setName, ...[...(hello.hosts ?? []), ...(hello.passives ?? []), ...(hello.arbiters ?? [])].sort()]
    : client.options.hosts.map((host) => host.toString()).sort();
  return sha256().update(JSON.stringify(members)).digest("hex");
};

/** The file one collection is written to; never a path outside the folder. */
export const collectionFileName = (name) => {
  const encoded = [...Buffer.from(name, "utf8")]
    .map((byte) => {
      const character = String.fromCharCode(byte);
      return /[A-Za-z0-9_-]/.test(character)
        ? character
        : `%${byte.toString(16).padStart(2, "0").toUpperCase()}`;
    })
    .join("");
  const stem = encoded.length <= 200 ? encoded : sha256().update(name).digest("hex");
  return `${stem}.ndjson`;
};

/** One stored document, as BSON bytes, from one line of a backup file. */
export const decodeLine = (line) => BSON.serialize(EJSON.parse(line, CANONICAL));

/**
 * One stored document as a line of canonical Extended JSON, and whether that
 * line reproduces the document byte for byte. It does not when an embedded
 * document has number-like field names out of numeric order (JavaScript
 * reorders them) or looks like an Extended JSON wrapper such as
 * {"$numberLong": "1"} stored as a plain document.
 */
export const encodeDocument = (raw) => {
  try {
    const line = EJSON.stringify(BSON.deserialize(raw, RAW_READ), CANONICAL);
    return { line, exact: Buffer.compare(raw, decodeLine(line)) === 0 };
  } catch {
    return { line: "", exact: false };
  }
};

const plain = (value) => EJSON.serialize(value, { relaxed: true });

const describeIndex = (collection, index) => {
  const fields = Object.keys(index.key ?? {});
  if (fields.includes("_fts")) {
    throw new BackupError(
      `Collection "${collection}" has a text index, which this tool does not copy. Use mongodump for this database.`,
    );
  }
  if (fields.some((field) => /^\d+$/.test(field))) {
    throw new BackupError(
      `Collection "${collection}" has an index on a field whose name is a whole number, which this tool does not copy. Use mongodump for this database.`,
    );
  }
  const kept = Object.fromEntries(
    Object.entries(index).filter(([field]) => !IGNORED_INDEX_FIELDS.includes(field)),
  );
  return plain(kept);
};

const describeCollection = (info) => {
  const options = info.options ?? {};
  const unsupported = Object.keys(options).filter(
    (option) => !COPIED_COLLECTION_OPTIONS.includes(option),
  );
  if ((info.type ?? "collection") !== "collection" || unsupported.length > 0) {
    const kind = unsupported.length > 0 ? `options: ${unsupported.sort().join(", ")}` : `type: ${info.type}`;
    throw new BackupError(
      `"${info.name}" is not an ordinary collection (${kind}), which this tool does not copy. Use mongodump for this database.`,
    );
  }
  return plain(options);
};

const isSystemCollection = (name) => name.startsWith("system.");

const byName = (left, right) => (left.name < right.name ? -1 : left.name > right.name ? 1 : 0);

/**
 * The read side of a database, as the backup and the verification use it.
 * Documents come back as the server's own BSON bytes (the driver's `raw`
 * option), in `_id` order under the simple collation, so two reads of the same
 * data produce the same bytes in the same order.
 */
export const mongoSource = (db) => ({
  database: db.databaseName,
  listCollections: () => db.listCollections({}, { nameOnly: false }).toArray(),
  listIndexes: (name) => db.collection(name).listIndexes().toArray(),
  documents: (name) =>
    db.collection(name).find({}, { raw: true, sort: { _id: 1 }, collation: { locale: "simple" } }),
});

/** Every ordinary collection with its options and indexes; no documents yet. */
const describeDatabase = async (source) => {
  const infos = (await source.listCollections()).sort(byName);
  const skipped = infos
    .filter((info) => isSystemCollection(info.name))
    .map((info) => ({ name: info.name, reason: "system collection" }));
  const collections = [];
  for (const info of infos.filter((candidate) => !isSystemCollection(candidate.name))) {
    const options = describeCollection(info);
    const indexes = (await source.listIndexes(info.name))
      .map((index) => describeIndex(info.name, index))
      .sort(byName);
    collections.push({ name: info.name, options, indexes });
  }
  return { collections, skipped };
};

/** Count and content hash of one collection: sha256 over its documents' BSON bytes in `_id` order. */
const fingerprintCollection = async (source, name, onDocument) => {
  const hash = sha256();
  let documents = 0;
  for await (const raw of source.documents(name)) {
    hash.update(raw);
    documents += 1;
    if (onDocument) {
      await onDocument(raw);
    }
  }
  return { documents, contentSha256: hash.digest("hex") };
};

const writeCollectionFile = async (source, name, file) => {
  const handle = await open(file, "wx", 0o600);
  const fileHash = sha256();
  let pending = [];
  let pendingBytes = 0;
  const flush = async () => {
    if (pending.length > 0) {
      const chunk = Buffer.concat(pending);
      fileHash.update(chunk);
      await handle.writeFile(chunk);
      pending = [];
      pendingBytes = 0;
    }
  };
  try {
    const fingerprint = await fingerprintCollection(source, name, async (raw) => {
      const { line, exact } = encodeDocument(raw);
      if (!exact) {
        throw new BackupError(
          `Collection "${name}" holds a document that Extended JSON cannot reproduce exactly. Use mongodump for this database.`,
        );
      }
      const bytes = Buffer.from(`${line}\n`, "utf8");
      pending.push(bytes);
      pendingBytes += bytes.length;
      if (pendingBytes >= WRITE_BUFFER_BYTES) {
        await flush();
      }
    });
    await flush();
    return { ...fingerprint, fileSha256: fileHash.digest("hex") };
  } finally {
    await handle.close();
  }
};

const createBackupFolder = async (directory) => {
  const existing = await stat(directory).catch(() => null);
  if (existing) {
    throw new BackupError("The backup folder already exists. Give the path of a folder that does not exist yet.");
  }
  await mkdir(directory, { recursive: true, mode: 0o700 });
  // mkdir's mode is narrowed by the umask, never widened; set it outright.
  await chmod(directory, 0o700);
};

const everyInOrder = async (items, check) => {
  for (const item of items) {
    if (!(await check(item))) {
      return false;
    }
  }
  return true;
};

const manifestBytes = (manifest) => Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`, "utf8");

/**
 * Writes a logical backup of one database to a new folder that only its owner
 * can read: one file of canonical Extended JSON per collection, and a manifest
 * with each collection's options, indexes, document count and hashes.
 *
 * Only reads are sent to the source. Every collection is read twice; if the
 * second read differs from the first, something wrote to the database while
 * the backup ran, the backup fails and the folder is removed.
 */
export const backupDatabase = async ({ source, deployment, directory, now = new Date() }) => {
  const first = await describeDatabase(source);
  await createBackupFolder(directory);
  try {
    /** @type {BackupCollection[]} */
    const collections = [];
    for (const collection of first.collections) {
      const file = collectionFileName(collection.name);
      const written = await writeCollectionFile(source, collection.name, path.join(directory, file));
      collections.push({ name: collection.name, file, ...written, options: collection.options, indexes: collection.indexes });
    }

    const second = await describeDatabase(source);
    const stable =
      JSON.stringify(second) === JSON.stringify(first) &&
      (await everyInOrder(collections, async (collection) => {
        const again = await fingerprintCollection(source, collection.name);
        return again.documents === collection.documents && again.contentSha256 === collection.contentSha256;
      }));
    if (!stable) {
      throw new BackupError(
        "The database changed while the backup ran, so the copy would not show one moment. Nothing was kept. Run it again while nobody is using the app.",
      );
    }

    /** @type {BackupManifest} */
    const manifest = {
      format: BACKUP_FORMAT,
      formatVersion: BACKUP_FORMAT_VERSION,
      createdAt: now.toISOString(),
      source: { database: source.database, deployment },
      totals: {
        collections: collections.length,
        documents: collections.reduce((sum, collection) => sum + collection.documents, 0),
      },
      collections,
      skipped: first.skipped,
    };
    const bytes = manifestBytes(manifest);
    const handle = await open(path.join(directory, MANIFEST_FILE), "wx", 0o600);
    try {
      await handle.writeFile(bytes);
    } finally {
      await handle.close();
    }
    return { manifest, manifestSha256: sha256().update(bytes).digest("hex") };
  } catch (error) {
    // The folder did not exist before this run, so everything in it is ours.
    await rm(directory, { recursive: true, force: true });
    throw error;
  }
};

const isRecord = (value) => typeof value === "object" && value !== null && !Array.isArray(value);
const isCount = (value) => Number.isSafeInteger(value) && value >= 0;

/** @returns {BackupManifest} */
const validateManifest = (manifest) => {
  const invalid = (what) => new BackupError(`The manifest is not one this tool wrote: ${what}.`);
  if (!isRecord(manifest) || manifest.format !== BACKUP_FORMAT) {
    throw invalid("wrong format");
  }
  if (manifest.formatVersion !== BACKUP_FORMAT_VERSION) {
    throw invalid("unknown format version");
  }
  if (typeof manifest.createdAt !== "string") {
    throw invalid("no creation time");
  }
  if (!isRecord(manifest.source) || typeof manifest.source.database !== "string" || !SHA256.test(manifest.source.deployment ?? "")) {
    throw invalid("no source");
  }
  if (!Array.isArray(manifest.collections)) {
    throw invalid("no collections");
  }
  if (!Array.isArray(manifest.skipped)) {
    throw invalid("no list of skipped collections");
  }
  const names = new Set();
  for (const collection of manifest.collections) {
    if (!isRecord(collection) || typeof collection.name !== "string" || collection.name === "" || isSystemCollection(collection.name)) {
      throw invalid("a collection without a usable name");
    }
    if (names.has(collection.name)) {
      throw invalid("a collection listed twice");
    }
    names.add(collection.name);
    // The file name is derived from the collection name, so an edited manifest cannot point outside the folder.
    if (collection.file !== collectionFileName(collection.name)) {
      throw invalid("a collection with an unexpected file name");
    }
    if (!isCount(collection.documents) || !SHA256.test(collection.contentSha256 ?? "") || !SHA256.test(collection.fileSha256 ?? "")) {
      throw invalid("a collection without a count or hashes");
    }
    if (!isRecord(collection.options) || Object.keys(collection.options).some((option) => !COPIED_COLLECTION_OPTIONS.includes(option))) {
      throw invalid("a collection with unexpected options");
    }
    if (
      !Array.isArray(collection.indexes) ||
      collection.indexes.some((index) => !isRecord(index) || typeof index.name !== "string" || !isRecord(index.key))
    ) {
      throw invalid("a collection with unusable indexes");
    }
  }
  // The totals are what the tool prints after a restore, so they must agree with the collections.
  if (
    !isRecord(manifest.totals) ||
    manifest.totals.collections !== manifest.collections.length ||
    manifest.totals.documents !== manifest.collections.reduce((sum, collection) => sum + collection.documents, 0)
  ) {
    throw invalid("totals that do not match its collections");
  }
  return manifest;
};

/** The manifest of a backup folder, and the sha256 of its file as the backup's identity. */
export const readManifest = async (directory) => {
  const bytes = await readFile(path.join(directory, MANIFEST_FILE)).catch(() => null);
  if (!bytes) {
    throw new BackupError("The folder has no manifest.json. It is not a finished backup.");
  }
  let parsed;
  try {
    parsed = JSON.parse(bytes.toString("utf8"));
  } catch {
    throw new BackupError("The manifest is not one this tool wrote: it is not JSON.");
  }
  return { manifest: validateManifest(parsed), manifestSha256: sha256().update(bytes).digest("hex") };
};

/**
 * The lines of one backup file as bytes. Lines end at a line feed only: JSON
 * escapes line feeds inside strings but leaves U+2028 as it is, and Node's
 * readline would split a line there.
 */
const readLines = async function* (file, fileHash) {
  let rest = Buffer.alloc(0);
  for await (const chunk of createReadStream(file)) {
    fileHash.update(chunk);
    let data = rest.length > 0 ? Buffer.concat([rest, chunk]) : chunk;
    let end = data.indexOf(0x0a);
    while (end !== -1) {
      yield data.subarray(0, end);
      data = data.subarray(end + 1);
      end = data.indexOf(0x0a);
    }
    rest = data;
  }
  if (rest.length > 0) {
    yield rest;
  }
};

const checkCollectionFile = async (directory, collection, onDocument) => {
  const fileHash = sha256();
  const contentHash = sha256();
  let documents = 0;
  try {
    for await (const line of readLines(path.join(directory, collection.file), fileHash)) {
      let document;
      try {
        document = EJSON.parse(line.toString("utf8"), CANONICAL);
        contentHash.update(BSON.serialize(document));
      } catch {
        return [`${collection.name}: its file has a line that is not a document`];
      }
      documents += 1;
      if (onDocument) {
        await onDocument(document, line.length);
      }
    }
  } catch (error) {
    if (error?.code === "ENOENT") {
      return [`${collection.name}: its file is missing`];
    }
    throw error;
  }
  const problems = [];
  if (fileHash.digest("hex") !== collection.fileSha256) {
    problems.push(`${collection.name}: its file does not match the hash in the manifest`);
  }
  if (documents !== collection.documents) {
    problems.push(`${collection.name}: ${documents} documents in its file, ${collection.documents} in the manifest`);
  }
  if (contentHash.digest("hex") !== collection.contentSha256) {
    problems.push(`${collection.name}: its documents do not match the content hash in the manifest`);
  }
  return problems;
};

/**
 * Checks a backup folder against its own manifest without any database: every
 * file is present, unchanged, and holds the documents the manifest counted, and
 * the folder holds no other file.
 */
export const checkBackupFolder = async (directory) => {
  const { manifest, manifestSha256 } = await readManifest(directory);
  const problems = [];
  for (const collection of manifest.collections) {
    problems.push(...(await checkCollectionFile(directory, collection)));
  }
  const listed = new Set([MANIFEST_FILE, ...manifest.collections.map((collection) => collection.file)]);
  for (const file of (await readdir(directory)).sort()) {
    if (!listed.has(file)) {
      problems.push(`${file}: in the folder, not in the manifest`);
    }
  }
  return { manifest, manifestSha256, problems };
};

const comparable = (value) => JSON.stringify(value);

/**
 * Compares a database with a backup's manifest: the same collections, and for
 * each the same options, indexes, document count and content hash. The hash is
 * over each document's BSON bytes, so a value whose type changed counts as a
 * difference. Reads only.
 */
export const verifyDatabase = async ({ source, manifest }) => {
  const actual = await describeDatabase(source);
  const differences = [];
  const expectedNames = new Set(manifest.collections.map((collection) => collection.name));
  for (const collection of actual.collections) {
    if (!expectedNames.has(collection.name)) {
      differences.push(`${collection.name}: in the database, not in the backup`);
    }
  }
  for (const expected of manifest.collections) {
    const found = actual.collections.find((collection) => collection.name === expected.name);
    if (!found) {
      differences.push(`${expected.name}: in the backup, not in the database`);
      continue;
    }
    if (comparable(found.options) !== comparable(expected.options)) {
      differences.push(`${expected.name}: collection options differ`);
    }
    const expectedIndexes = [...expected.indexes].sort(byName);
    for (const index of expectedIndexes) {
      const match = found.indexes.find((candidate) => candidate.name === index.name);
      if (!match) {
        differences.push(`${expected.name}: index ${index.name} is missing`);
      } else if (comparable(match) !== comparable(index)) {
        differences.push(`${expected.name}: index ${index.name} differs`);
      }
    }
    for (const index of found.indexes) {
      if (!expectedIndexes.some((candidate) => candidate.name === index.name)) {
        differences.push(`${expected.name}: index ${index.name} is not in the backup`);
      }
    }
    const fingerprint = await fingerprintCollection(source, expected.name);
    if (fingerprint.documents !== expected.documents) {
      differences.push(`${expected.name}: ${fingerprint.documents} documents in the database, ${expected.documents} in the backup`);
    } else if (fingerprint.contentSha256 !== expected.contentSha256) {
      differences.push(`${expected.name}: documents differ from the backup`);
    }
  }
  return { differences };
};

const assertRestoreTarget = async ({ db, manifest, deployment }) => {
  if (manifest.source.database === db.databaseName && manifest.source.deployment === deployment) {
    throw new BackupError(
      "The target is the database this backup was taken from. Restore into a different, empty database.",
    );
  }
  const existing = (await db.listCollections({}, { nameOnly: true }).toArray())
    .map((info) => info.name)
    .filter((name) => !isSystemCollection(name));
  if (existing.length === 0) {
    return;
  }
  for (const name of existing) {
    if (await db.collection(name).findOne({}, { projection: { _id: 1 } })) {
      throw new BackupError(
        "The target database already holds documents. Restore only into an empty database; this tool never overwrites or merges.",
      );
    }
  }
  throw new BackupError(
    `The target database already has ${existing.length} collection(s), though no documents. Restore only into a database with no collections.`,
  );
};

const restoreCollection = async ({ db, directory, collection }) => {
  await db.createCollection(collection.name, EJSON.deserialize(collection.options, { relaxed: true }));
  const target = db.collection(collection.name);
  let batch = [];
  let batchBytes = 0;
  const flush = async () => {
    if (batch.length > 0) {
      await target.insertMany(batch, { ordered: true, writeConcern: { w: "majority" } });
      batch = [];
      batchBytes = 0;
    }
  };
  const problems = await checkCollectionFile(directory, collection, async (document, bytes) => {
    batch.push(document);
    batchBytes += bytes;
    if (batch.length >= INSERT_BATCH_DOCUMENTS || batchBytes >= INSERT_BATCH_BYTES) {
      await flush();
    }
  });
  if (problems.length > 0) {
    throw new BackupError(`The backup folder changed during the restore: ${problems.join("; ")}.`);
  }
  await flush();
  // On a collection with a default collation, listIndexes shows no collation
  // for an index that uses the simple one, and an index created without a
  // collation takes the collection's default:
  // https://www.mongodb.com/docs/manual/reference/command/createIndexes/
  const simple = collection.options.collation ? { collation: { locale: "simple" } } : {};
  const indexes = collection.indexes
    .filter((index) => index.name !== "_id_")
    .map((index) => ({ ...simple, ...EJSON.deserialize(index, { relaxed: true }) }));
  if (indexes.length > 0) {
    await target.createIndexes(indexes, { writeConcern: { w: "majority" } });
  }
};

/**
 * Restores a backup folder into an empty database and proves the result.
 *
 * Refused before anything is written: a folder that fails its own check, the
 * database the backup was taken from, and a target that has any collection.
 * It only creates collections, inserts documents and builds indexes; it never
 * drops, updates or deletes.
 */
export const restoreDatabase = async ({ db, deployment, directory }) => {
  const { manifest, manifestSha256, problems } = await checkBackupFolder(directory);
  if (problems.length > 0) {
    throw new BackupError(`The backup folder does not match its manifest: ${problems.join("; ")}.`);
  }
  await assertRestoreTarget({ db, manifest, deployment });
  for (const collection of manifest.collections) {
    await restoreCollection({ db, directory, collection });
  }
  const { differences } = await verifyDatabase({ source: mongoSource(db), manifest });
  if (differences.length > 0) {
    throw new BackupError(`The restored database does not equal the backup: ${differences.join("; ")}.`);
  }
  return { manifest, manifestSha256 };
};
