import { parseSeedPasswords } from "../prod-check/config.mjs";
import { assertLocalContext } from "../workflow-demo/config.mjs";

export const THEMES = ["dark", "light"];
export const VIEWPORTS = {
  desktop: { width: 1280, height: 800 },
  phone: { width: 390, height: 844 },
};
// WCAG 1.4.10 Reflow asks for no horizontal scrolling at this width.
export const NARROW_WIDTH = 320;

// pilotEnabled() is false while the dry-run workflow is on, so the app is started
// once per profile. The placeholder GitHub values only make the sign-in page show
// its GitHub button; the check never presses it.
export const PROFILES = {
  standard: { AGENCYOS_OPERATOR_PILOT: "true" },
  "dry-run": {
    AGENCYOS_DRY_RUN_WORKFLOW: "true",
    AUTH_GITHUB_ID: "ui-check-placeholder",
    AUTH_GITHUB_SECRET: "ui-check-placeholder",
  },
};

const LOOPBACK = new Set(["127.0.0.1", "localhost", "[::1]"]);
// The second name is the form the operator pilot demands of its own database.
const DATABASE = /^(agency|agencyos_pilot)_uicheck_test_[a-f0-9]+$/;

const list = (value, allowed, label) => {
  const items = value.split(",").filter(Boolean);
  if (!items.length || items.some(item => !allowed.includes(item))) {
    throw new Error(`${label} must be a comma-separated list of: ${allowed.join(", ")}`);
  }
  return [...new Set(items)];
};

export function parseCheckArgs(args) {
  const options = {
    out: undefined, only: undefined, chromium: undefined, noSandbox: false, selfTest: false,
    headed: false, themes: [...THEMES], viewports: Object.keys(VIEWPORTS),
  };
  for (let index = 0; index < args.length; index++) {
    const arg = args[index];
    const [flag, inline] = arg.includes("=") ? [arg.slice(0, arg.indexOf("=")), arg.slice(arg.indexOf("=") + 1)] : [arg];
    const value = () => {
      const given = inline ?? args[++index];
      if (!given || (inline === undefined && given.startsWith("--"))) throw new Error(`${flag} needs a value`);
      return given;
    };
    if (flag === "--out") options.out = value();
    else if (flag === "--only") options.only = value();
    else if (flag === "--chromium" && inline) options.chromium = inline;
    else if (arg === "--no-sandbox") options.noSandbox = true;
    else if (arg === "--self-test") options.selfTest = true;
    else if (flag === "--themes" && inline !== undefined) options.themes = list(inline, THEMES, "--themes");
    else if (flag === "--viewports" && inline !== undefined) options.viewports = list(inline, Object.keys(VIEWPORTS), "--viewports");
    else throw new Error(`Unknown ui-check option: ${arg}`);
  }
  if (!options.selfTest && !options.out) throw new Error("--out <folder> is required");
  return options;
}

const parseMongo = uri => {
  const url = new URL(uri);
  if (url.protocol !== "mongodb:" || !LOOPBACK.has(url.hostname) || !url.port || url.username || url.password || url.hash
    || !["", "?directConnection=true"].includes(url.search)) {
    throw new Error("The UI check needs a MongoDB server on loopback, without credentials or extra options");
  }
  return url;
};

/** The name of one of the check's own databases, from a URI built by checkDatabases. */
export function validateCheckMongo(uri) {
  const database = parseMongo(uri).pathname.slice(1);
  if (!DATABASE.test(database)) throw new Error("The UI check only uses its own uicheck_test databases");
  return database;
}

/**
 * Two fresh databases for this run on the server MONGODB_TEST_URI points at:
 * one for the app and one for the operator pilot, which refuses to share.
 * @param {string | undefined} serverUri
 * @param {string} id
 */
export function checkDatabases(serverUri, id) {
  if (!serverUri) throw new Error("Set MONGODB_TEST_URI to a local MongoDB server (loopback, database name containing \"test\")");
  const url = parseMongo(serverUri);
  if (!/test/i.test(url.pathname)) throw new Error("MONGODB_TEST_URI must name a test database");
  const [uri, pilotUri] = ["agency", "agencyos_pilot"].map(prefix => `mongodb://${url.host}/${prefix}_uicheck_test_${id}${url.search}`);
  validateCheckMongo(uri);
  validateCheckMongo(pilotUri);
  return { uri, pilotUri };
}

/**
 * The environment the local app is started with.
 * @param {{ uri: string, pilotUri: string, port: number, secret: string, fontMock: string, profile: string, parent?: Record<string, string | undefined> }} input
 */
export function checkEnvironment({ uri, pilotUri, port, secret, fontMock, profile, parent = process.env }) {
  assertLocalContext(parent);
  validateCheckMongo(uri);
  validateCheckMongo(pilotUri);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("Invalid local app port");
  if (!Object.hasOwn(PROFILES, profile)) throw new Error(`Unknown app profile: ${profile}`);
  // An allowlist: no provider key, proxy or production flag is inherited from the shell.
  return {
    PATH: parent.PATH ?? "",
    ...(parent.SystemRoot ? { SystemRoot: parent.SystemRoot } : {}),
    NODE_ENV: "development", NEXT_TELEMETRY_DISABLED: "1",
    AGENCYOS_ENABLE_DEMO_AUTH: "true",
    AUTH_URL: `http://localhost:${port}`, AUTH_TRUST_HOST: "true", AUTH_SECRET: secret,
    MONGODB_URI: uri, NEXT_FONT_GOOGLE_MOCKED_RESPONSES: fontMock,
    ...PROFILES[profile],
    ...(PROFILES[profile].AGENCYOS_OPERATOR_PILOT ? { AGENCYOS_OPERATOR_PILOT_MONGODB_URI: pilotUri } : {}),
  };
}

/**
 * Reads the development-only accounts out of src/lib/auth/seed-users.ts, and
 * their passwords out of src/lib/demo/demo-credentials.ts.
 */
export function parseSeedUsers(source, credentialsSource) {
  const passwords = parseSeedPasswords(credentialsSource);
  const users = [...source.matchAll(/id:\s*"([^"]+)",\s*email:\s*"([^"]+)",\s*role:\s*"([^"]+)"/g)]
    .map(([, id, email, role]) => ({ email, password: passwords[id], role }));
  const clientId = source.match(/SEED_CLIENT_ID\s*=\s*"([a-f0-9]{24})"/)?.[1];
  const operator = users.find(user => user.role === "agent-operator");
  const client = users.find(user => user.role === "client");
  if (!operator?.password || !client?.password || !clientId) {
    throw new Error("Could not read the seed operator and client from src/lib/auth/seed-users.ts, with their passwords from src/lib/demo/demo-credentials.ts");
  }
  return { operator, client, clientId };
}

/**
 * The states a run checks: all of them, or those whose name contains `only`, or one of its
 * comma-separated parts.
 * @template {{ name: string }} State
 * @param {State[]} states
 * @param {string} [only]
 * @returns {State[]}
 */
export function selectStates(states, only) {
  const parts = only?.split(",").map(part => part.trim()).filter(Boolean) ?? [];
  const selected = parts.length ? states.filter(state => parts.some(part => state.name.includes(part))) : states;
  if (!selected.length) throw new Error(`No page state has "${only}" in its name. Known: ${states.map(state => state.name).join(", ")}`);
  return selected;
}
