import { assertLocalContext } from "../workflow-demo/config.mjs";

const LOOPBACK = new Set(["127.0.0.1", "localhost", "[::1]"]);
const DATABASE = /^agency_prodcheck_test_[a-f0-9]+$/;
const COMMIT = /^[0-9a-f]{7,40}$/;

/** The GitHub account the check signs in as, and one that is not on the allowlist. */
export const LISTED_ACCOUNT = "4242";
export const UNLISTED_ACCOUNT = "4343";

export function parseProdCheckArgs(args) {
  const options = { out: undefined, commit: "HEAD" };
  for (let index = 0; index < args.length; index++) {
    const arg = args[index];
    const [flag, inline] = arg.includes("=") ? [arg.slice(0, arg.indexOf("=")), arg.slice(arg.indexOf("=") + 1)] : [arg];
    const value = () => {
      const given = inline ?? args[++index];
      if (!given || (inline === undefined && given.startsWith("--"))) throw new Error(`${flag} needs a value`);
      return given;
    };
    if (flag === "--out") options.out = value();
    else if (flag === "--commit") options.commit = value();
    else throw new Error(`Unknown prod-check option: ${arg}`);
  }
  if (!options.out) throw new Error("--out <folder> is required");
  if (options.commit !== "HEAD" && !COMMIT.test(options.commit)) throw new Error("--commit takes a commit id of 7 to 40 hex characters");
  return options;
}

const parseMongo = uri => {
  const url = new URL(uri);
  if (url.protocol !== "mongodb:" || !LOOPBACK.has(url.hostname) || !url.port || url.username || url.password || url.hash
    || !["", "?directConnection=true"].includes(url.search)) {
    throw new Error("The production check needs a MongoDB server on loopback, without credentials or extra options");
  }
  return url;
};

/** The name of the check's own database, from a URI built by checkDatabase. */
export function validateProdCheckMongo(uri) {
  const database = parseMongo(uri).pathname.slice(1);
  if (!DATABASE.test(database)) throw new Error("The production check only uses its own prodcheck_test database");
  return database;
}

/**
 * A fresh database for this run on the server MONGODB_TEST_URI points at.
 * @param {string | undefined} serverUri
 * @param {string} id
 */
export function checkDatabase(serverUri, id) {
  if (!serverUri) throw new Error("Set MONGODB_TEST_URI to a local MongoDB server (loopback, database name containing \"test\")");
  const url = parseMongo(serverUri);
  if (!/test/i.test(url.pathname)) throw new Error("MONGODB_TEST_URI must name a test database");
  const uri = `mongodb://${url.host}/agency_prodcheck_test_${id}${url.search}`;
  validateProdCheckMongo(uri);
  return uri;
}

/**
 * The environment the production build is made and started with: what a careful
 * deployment sets, plus the one flag a careless one might carry.
 * @param {{ uri: string, port: number, secret: string, fontMock: string, parent?: Record<string, string | undefined> }} input
 */
export function prodEnvironment({ uri, port, secret, fontMock, parent = process.env }) {
  assertLocalContext(parent);
  validateProdCheckMongo(uri);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("Invalid local app port");
  // An allowlist: no provider key, proxy or OAuth secret is inherited from the shell.
  return {
    PATH: parent.PATH ?? "",
    ...(parent.SystemRoot ? { SystemRoot: parent.SystemRoot } : {}),
    NODE_ENV: "production", NEXT_TELEMETRY_DISABLED: "1",
    AUTH_URL: `http://127.0.0.1:${port}`, AUTH_TRUST_HOST: "true", AUTH_SECRET: secret,
    MONGODB_URI: uri, NEXT_FONT_GOOGLE_MOCKED_RESPONSES: fontMock,
    AGENCYOS_GITHUB_ADMIN_IDS: LISTED_ACCOUNT,
    // A production build must ignore this flag: the check proves it does.
    AGENCYOS_ENABLE_DEMO_AUTH: "true",
  };
}

const KINDS = { "○": "static", "●": "static", "ƒ": "dynamic" };

/**
 * The routes `next build` printed, each with how it is served.
 * @param {string} buildOutput
 * @returns {{ route: string, kind: "static" | "dynamic" }[]}
 */
export function parseRouteTable(buildOutput) {
  return [...buildOutput.matchAll(/^[┌├└]\s+([○●ƒ])\s+(\/\S*)/gm)].map(([, symbol, route]) => ({ route, kind: KINDS[symbol] }));
}

/** A route that reads the session or the database must be rendered per request, never at build time. */
export const mustBeDynamic = route => /^\/(api|dashboard|portal)(\/|$)/.test(route);

/**
 * What is wrong with the route table, as sentences. Empty when it is sound.
 * @param {{ route: string, kind: string }[]} routes
 */
export function routeTableProblems(routes) {
  const problems = routes.filter(({ route, kind }) => mustBeDynamic(route) && kind !== "dynamic")
    .map(({ route }) => `${route} is built once at build time, so it would show the same answer to everyone`);
  for (const needed of ["/api/health", "/dashboard", "/signin"]) {
    if (!routes.some(({ route }) => route === needed)) problems.push(`${needed} is missing from the build`);
  }
  return problems;
}

// What the check itself provokes: a seed password where no password provider exists,
// and a session cookie encrypted with another secret.
const EXPECTED_ERRORS = [/^\[auth\]\[error\] Error: Provider with id "credentials" not found\./, /^\[auth\]\[error\] JWTSessionError: /];
const CONTINUATION = /^(\s+at |\[auth\]\[(cause|details)\])/;

/**
 * The error lines in the server's output that the check did not provoke itself.
 * @param {string} log
 */
export function unexpectedLogLines(log) {
  return log.replace(/\u001b\[[0-9;]*m/g, "").split("\n")
    .filter(line => /error|exception|unhandled|warn/i.test(line) && !CONTINUATION.test(line) && !EXPECTED_ERRORS.some(expected => expected.test(line)));
}

/**
 * The session token Auth.js stores after a GitHub sign-in (src/auth.ts, the jwt callback).
 * @param {string} accountId
 */
export const githubToken = accountId => ({
  sub: `github:${accountId}`, name: "Production check", email: "prod-check@example.test",
  id: `github:${accountId}`, role: "admin", tenantId: "tenant-default", authSource: "github",
});

/** A session token shaped as local demo sign-in issues it, for a seed account. */
export const demoToken = ({ id, email, role, tenantId }) => ({ sub: id, email, id, role, tenantId, authSource: "demo" });

/** Reads the development-only admin account out of src/lib/auth/seed-users.ts. */
export function parseSeedAdmin(source) {
  const match = source.match(/id:\s*"([^"]+)",\s*email:\s*"([^"]+)",\s*password:\s*"([^"]+)",\s*role:\s*"admin"/);
  const tenantId = source.match(/DEFAULT_TENANT_ID\s*=\s*"([^"]+)"/)?.[1];
  if (!match || !tenantId) throw new Error("Could not read the seed admin from src/lib/auth/seed-users.ts");
  return { id: match[1], email: match[2], password: match[3], role: "admin", tenantId };
}
