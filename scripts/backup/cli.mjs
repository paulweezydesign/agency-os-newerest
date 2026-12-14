import path from "node:path";
import {
  BackupError,
  SOURCE_URI_VARIABLE,
  TARGET_URI_VARIABLE,
  backupDatabase,
  checkBackupFolder,
  describeDeployment,
  describeError,
  mongoSource,
  openDatabase,
  readManifest,
  restoreDatabase,
  verifyDatabase,
} from "./lib.mjs";

export const USAGE = `Usage: node scripts/backup/run.mjs <command> <folder>

  backup <new folder>   Copy the database in ${SOURCE_URI_VARIABLE} to a folder that does not exist yet.
  check <folder>        Check a backup folder against its own manifest. No database.
  restore <folder>      Restore a backup into the EMPTY database in ${TARGET_URI_VARIABLE}, then verify it.
  verify <folder>       Compare the database in ${TARGET_URI_VARIABLE} with a backup. Reads only.

Connection strings are read from those environment variables, never from
arguments, and are never printed. See docs/data-safety.md.`;

const countIndexes = (manifest) =>
  manifest.collections.reduce(
    (sum, collection) => sum + collection.indexes.filter((index) => index.name !== "_id_").length,
    0,
  );

const describeBackup = (manifest, manifestSha256) =>
  `backup ${manifestSha256} of database "${manifest.source.database}", taken ${manifest.createdAt}`;

const withDatabase = async (variable, env, work) => {
  const { client, db } = await openDatabase(variable, env);
  try {
    return await work({ db, deployment: await describeDeployment(client) });
  } finally {
    await client.close();
  }
};

const commands = {
  backup: (directory, env, print) =>
    withDatabase(SOURCE_URI_VARIABLE, env, async ({ db, deployment }) => {
      print(`Backing up database "${db.databaseName}" to ${directory}`);
      const { manifest, manifestSha256 } = await backupDatabase({
        source: mongoSource(db),
        deployment,
        directory,
      });
      for (const collection of manifest.collections) {
        print(`  ${collection.name}: ${collection.documents} documents, ${collection.indexes.length} indexes`);
      }
      for (const skipped of manifest.skipped) {
        print(`  ${skipped.name}: not copied (${skipped.reason})`);
      }
      print(`Backup finished: ${manifest.totals.collections} collections, ${manifest.totals.documents} documents.`);
      print(`Backup id (sha256 of manifest.json): ${manifestSha256}`);
      print("The folder holds client data in clear. Encrypt it before it leaves this machine.");
    }),

  check: async (directory, _env, print) => {
    const { manifest, manifestSha256, problems } = await checkBackupFolder(directory);
    if (problems.length > 0) {
      throw new BackupError(`The backup folder does not match its manifest: ${problems.join("; ")}.`);
    }
    print(`The folder matches its manifest: ${describeBackup(manifest, manifestSha256)}.`);
    print(`${manifest.totals.collections} collections, ${manifest.totals.documents} documents.`);
  },

  restore: (directory, env, print) =>
    withDatabase(TARGET_URI_VARIABLE, env, async ({ db, deployment }) => {
      const described = await readManifest(directory);
      print(`Restoring ${describeBackup(described.manifest, described.manifestSha256)} into database "${db.databaseName}"`);
      const { manifest } = await restoreDatabase({ db, deployment, directory });
      print(
        `Restored and verified: ${manifest.totals.collections} collections, ${manifest.totals.documents} documents, ${countIndexes(manifest)} indexes besides _id.`,
      );
    }),

  verify: (directory, env, print) =>
    withDatabase(TARGET_URI_VARIABLE, env, async ({ db }) => {
      const { manifest, manifestSha256, problems } = await checkBackupFolder(directory);
      if (problems.length > 0) {
        throw new BackupError(`The backup folder does not match its manifest: ${problems.join("; ")}.`);
      }
      const { differences } = await verifyDatabase({ source: mongoSource(db), manifest });
      if (differences.length > 0) {
        throw new BackupError(`Database "${db.databaseName}" does not equal the backup: ${differences.join("; ")}.`);
      }
      print(`Database "${db.databaseName}" equals ${describeBackup(manifest, manifestSha256)}:`);
      print(
        `${manifest.totals.collections} collections, ${manifest.totals.documents} documents, ${countIndexes(manifest)} indexes besides _id.`,
      );
    }),
};

/** Runs one command and returns the process exit code. Prints through `print` only. */
export const runCli = async (args, env, print) => {
  // Arguments show in process lists and shell history; a connection string must never be one.
  if (args.some((arg) => /^mongodb(\+srv)?:\/\//i.test(arg))) {
    print("A connection string was given as an argument. Remove it from your shell history, and set it in the environment variable instead.");
    return 2;
  }
  const [command, folder, ...extra] = args;
  if (!Object.hasOwn(commands, command ?? "") || !folder || extra.length > 0) {
    print(USAGE);
    return 2;
  }
  try {
    await commands[command](path.resolve(folder), env, print);
    return 0;
  } catch (error) {
    print(`Failed: ${describeError(error)}`);
    return 1;
  }
};
