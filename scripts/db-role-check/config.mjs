import { describeError } from "../backup/lib.mjs";

// https://www.mongodb.com/docs/manual/reference/error-codes/
export const NOT_AUTHORIZED = 13;
export const AUTHENTICATION_FAILED = 18;

export const SUITE_FILE = "src/lib/db-role-check/least-privilege-mongo.test.ts";
export const APP_URI_VARIABLE = "AGENCYOS_ROLE_CHECK_APP_URI";
export const PILOT_URI_VARIABLE = "AGENCYOS_ROLE_CHECK_PILOT_URI";
export const REPORT_VARIABLE = "AGENCYOS_ROLE_CHECK_REPORT";

export const USAGE = `Usage: node scripts/db-role-check/run.mjs --mongod=<path to a MongoDB 8.0 mongod> [--out <folder>]

Starts a MongoDB of its own with access control on, creates one user per role
in docs/data-safety.md, runs the app, the operator pilot and the backup tool as
those users, checks what each user is refused, and removes everything again.
--out keeps the PASS/FAIL lines and the logs, with no password, connection
string or host in them.`;

const LOOPBACK = new Set(["127.0.0.1", "localhost", "[::1]"]);
const RUN_ID = /^[a-f0-9]{16}$/;
// The pilot demands agencyos_pilot_[a-z0-9_]{1,35} (src/lib/operator-pilot/store.ts).
const DATABASE = /^agencyos_(pilot_)?rolecheck_test_[a-f0-9]{16}(_restore)?$/;

/** @param {string[]} args */
export const parseRoleCheckArgs = (args) => {
  const options = { mongod: undefined, out: undefined };
  for (let index = 0; index < args.length; index++) {
    const arg = args[index];
    if (/^mongodb(\+srv)?:\/\//i.test(arg)) throw new Error("The role check takes no connection string");
    const [flag, inline] = arg.includes("=") ? [arg.slice(0, arg.indexOf("=")), arg.slice(arg.indexOf("=") + 1)] : [arg];
    const value = () => {
      const given = inline ?? args[++index];
      if (!given || (inline === undefined && given.startsWith("--"))) throw new Error(`${flag} needs a value`);
      return given;
    };
    if (flag === "--mongod") options.mongod = value();
    else if (flag === "--out") options.out = value();
    else throw new Error(`Unknown option: ${arg}\n\n${USAGE}`);
  }
  if (!options.mongod) throw new Error(`--mongod=<path> is required\n\n${USAGE}`);
  return options;
};

/** The server version from `mongod --version`; only 8.0 is what the document claims. */
export const mongodVersion = (output) => {
  const version = /^db version v(\d+\.\d+\.\d+)\s*$/m.exec(output)?.[1];
  if (!version) throw new Error("Could not read the version from mongod --version");
  if (!version.startsWith("8.0.")) throw new Error(`The role check needs MongoDB 8.0; this mongod is ${version}`);
  return version;
};

/** The three databases of one run, each named as a test database of the role check. */
export const roleCheckDatabases = (id) => {
  if (!RUN_ID.test(id)) throw new Error("A run id is 16 hexadecimal characters");
  return {
    core: `agencyos_rolecheck_test_${id}`,
    pilot: `agencyos_pilot_rolecheck_test_${id}`,
    restore: `agencyos_rolecheck_test_${id}_restore`,
  };
};

export const ADMIN_USER = {
  name: "rolecheck_admin",
  // userAdminAnyDatabase creates the other users; readAnyDatabase lets the check compare data before and after.
  roles: [{ role: "userAdminAnyDatabase", db: "admin" }, { role: "readAnyDatabase", db: "admin" }],
};

/** One user per role the document names, each on one database only, and the database it works in. */
export const roleCheckUsers = (databases) => [
  { key: "app", name: "rolecheck_app", database: databases.core, roles: [{ role: "readWrite", db: databases.core }] },
  { key: "pilot", name: "rolecheck_pilot", database: databases.pilot, roles: [{ role: "readWrite", db: databases.pilot }] },
  { key: "backup", name: "rolecheck_backup", database: databases.core, roles: [{ role: "read", db: databases.core }] },
  { key: "restore", name: "rolecheck_restore", database: databases.restore, roles: [{ role: "readWrite", db: databases.restore }] },
];

/**
 * A connection string to the check's own mongod. The user name and password are
 * percent-encoded, as the connection string format requires:
 * https://www.mongodb.com/docs/manual/reference/connection-string/
 * @param {{ port: number, database?: string, user?: string, password?: string }} target
 */
export const roleCheckUri = ({ port, database = "", user, password }) => {
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("Invalid port");
  if (database && !DATABASE.test(database)) throw new Error("The role check only uses its own test databases");
  if (Boolean(user) !== Boolean(password)) throw new Error("A user needs a password, and a password a user");
  const credentials = user ? `${encodeURIComponent(user)}:${encodeURIComponent(password)}@` : "";
  const options = user ? "authSource=admin&directConnection=true" : "directConnection=true";
  return `mongodb://${credentials}127.0.0.1:${port}/${database}?${options}`;
};

const suiteUri = (value, variable, pattern) => {
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new Error(`${variable} is not a connection string`);
  }
  const database = decodeURIComponent(url.pathname.slice(1));
  if (url.protocol !== "mongodb:" || !LOOPBACK.has(url.hostname) || !url.port || !url.username || !url.password
    || !pattern.test(database)) {
    throw new Error(`${variable} must sign in to one of the role check's own databases on loopback`);
  }
  return value;
};

/**
 * The opt-in suite's targets: null when the role check did not start it, so an
 * ordinary run skips it; an error when only part of it, or something else, is set.
 */
export const suiteTargets = (env) => {
  const app = env[APP_URI_VARIABLE];
  const pilot = env[PILOT_URI_VARIABLE];
  const report = env[REPORT_VARIABLE];
  if (!app && !pilot && !report) return null;
  if (!app || !pilot || !report) throw new Error(`Set ${APP_URI_VARIABLE}, ${PILOT_URI_VARIABLE} and ${REPORT_VARIABLE} together`);
  return {
    appUri: suiteUri(app, APP_URI_VARIABLE, /^agencyos_rolecheck_test_[a-f0-9]{16}$/),
    pilotUri: suiteUri(pilot, PILOT_URI_VARIABLE, /^agencyos_pilot_rolecheck_test_[a-f0-9]{16}$/),
    report,
  };
};

/** The same connection string with the driver's command monitoring switched on. */
export const withCommandMonitoring = (uri) => `${uri}${uri.includes("?") ? "&" : "?"}monitorCommands=true`;

/**
 * The commands listed in docs/data-safety.md's table "What the app asks of the
 * database", and the aggregation stages it allows. Words in parentheses explain
 * where a command comes from and are not commands.
 */
export const documentedCommands = (markdown) => {
  const section = /^### What the app asks of the database\n([\s\S]*?)(?=^#{2,3} )/m.exec(markdown)?.[1];
  const rows = section?.split("\n").filter((line) => line.startsWith("| ") && !/^\| (What|---)/.test(line)) ?? [];
  if (!rows.length) throw new Error("docs/data-safety.md has no table under \"What the app asks of the database\"");
  const commands = new Set();
  const stages = new Set();
  for (const row of rows) {
    const cell = row.split("|")[2].replace(/\([^)]*\)/g, "");
    for (const [, name] of cell.matchAll(/`([^`]+)`/g)) (name.startsWith("$") ? stages : commands).add(name);
  }
  return { commands: [...commands].sort(), stages: [...stages].sort() };
};

/**
 * An allowlisted environment for a child process: nothing of the shell's but the path, home and temporary folder.
 * @param {Record<string, string | undefined>} parent
 * @param {Record<string, string>} extra
 */
export const childEnvironment = (parent, extra) => ({
  PATH: parent.PATH ?? "",
  ...(parent.HOME ? { HOME: parent.HOME } : {}),
  ...(parent.TMPDIR ? { TMPDIR: parent.TMPDIR } : {}),
  ...extra,
});

/**
 * Removes connection strings, the given secrets and hosts, and any loopback address with its port.
 * @param {unknown} text
 * @param {{ secrets?: string[], hosts?: string[] }} [hide]
 */
export const scrub = (text, { secrets = [], hosts = [] } = {}) => {
  let clean = String(text).replace(/mongodb(\+srv)?:\/\/[^\s"'`]+/gi, "<connection string>");
  for (const secret of secrets.filter(Boolean)) {
    for (const form of new Set([secret, encodeURIComponent(secret)])) clean = clean.split(form).join("<secret>");
  }
  for (const host of hosts.filter(Boolean)) clean = clean.split(host).join("<host>");
  return clean.replace(/(127\.0\.0\.1|\[?::1\]?|localhost)(:\d+)?/gi, "<host>");
};

/** What an attempt led to, as an error class and code only. */
export const outcome = (result) => ("error" in result ? describeError(result.error) : "allowed");

/** A step that expects MongoDB's "not authorized" refusal. */
export const refusalStep = (name, result) => ({
  name,
  ok: "error" in result && result.error?.code === NOT_AUTHORIZED,
  expected: `refused (code ${NOT_AUTHORIZED})`,
  seen: outcome(result),
});

export const formatStep = ({ name, ok, expected, seen }) => `${ok ? "PASS" : "FAIL"} ${name}: expected ${expected}; saw ${seen}`;
