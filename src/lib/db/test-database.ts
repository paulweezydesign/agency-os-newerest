// Decides whether an opt-in database test may use MONGODB_TEST_URI.
//
// Allowed:
// - a local MongoDB (127.0.0.1 or localhost), or
// - an Atlas cluster (*.mongodb.net), only when MONGODB_TEST_ALLOW_ATLAS=1 is also set.
// Either way the database name in the address must contain "test", so a suite
// never writes to the app's own database by accident.

const LOCAL_HOSTS = ["127.0.0.1", "localhost"];

const databaseName = (address: URL): string => decodeURIComponent(address.pathname.replace(/^\//, ""));

const isLocalHost = (address: URL): boolean => LOCAL_HOSTS.includes(address.hostname);

const isAtlasHost = (address: URL): boolean => address.hostname.endsWith(".mongodb.net");

const parse = (uri: string): URL | null => {
  try {
    return new URL(uri);
  } catch {
    return null;
  }
};

type TestDatabaseEnv = Record<string, string | undefined>;

export type TestDatabaseCheck = { allowed: true } | { allowed: false; reason: string };

export const checkTestDatabaseUri = (
  uri: string | undefined,
  env: TestDatabaseEnv = process.env,
): TestDatabaseCheck => {
  if (!uri) return { allowed: false, reason: "MONGODB_TEST_URI is not set" };
  const address = parse(uri);
  if (!address) return { allowed: false, reason: "MONGODB_TEST_URI is not a valid address" };
  if (!databaseName(address).includes("test")) {
    return { allowed: false, reason: "MONGODB_TEST_URI must name a database whose name contains \"test\"" };
  }
  if (address.protocol === "mongodb:" && isLocalHost(address)) return { allowed: true };
  if (isAtlasHost(address)) {
    if (env.MONGODB_TEST_ALLOW_ATLAS === "1") return { allowed: true };
    return { allowed: false, reason: "Atlas test databases also need MONGODB_TEST_ALLOW_ATLAS=1" };
  }
  return { allowed: false, reason: "MONGODB_TEST_URI must point at a local MongoDB or an Atlas cluster" };
};

export const isAllowedTestDatabaseUri = (uri: string | undefined, env: TestDatabaseEnv = process.env): boolean =>
  checkTestDatabaseUri(uri, env).allowed;

// Throws with the reason, for suites that should fail loudly on a wrong address.
export const assertTestDatabaseUri = (uri: string | undefined, env: TestDatabaseEnv = process.env): void => {
  const check = checkTestDatabaseUri(uri, env);
  if (!check.allowed) throw new Error(check.reason);
};
