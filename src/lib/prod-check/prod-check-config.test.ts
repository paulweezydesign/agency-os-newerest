import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { DEFAULT_TENANT_ID, seedUsers } from "@/lib/auth/seed-users";
import { resolveActiveSessionIdentity, type SignedSessionIdentity } from "@/lib/auth/operator-identity";
import {
  LISTED_ACCOUNT, UNLISTED_ACCOUNT, checkDatabase, demoToken, githubToken, mustBeDynamic, parseProdCheckArgs, parseRouteTable,
  parseSeedAdmin, prodEnvironment, routeTableProblems, validateProdCheckMongo,
} from "../../../scripts/prod-check/config.mjs";

const SERVER = "mongodb://127.0.0.1:27117/agencyos_verify_test?directConnection=true";

describe("prod-check command line", () => {
  it("reads the documented options", () => {
    expect(parseProdCheckArgs(["--out", "/tmp/report"])).toEqual({ out: "/tmp/report", commit: "HEAD" });
    expect(parseProdCheckArgs(["--out=/tmp/report", "--commit", "6cd9e91"])).toEqual({ out: "/tmp/report", commit: "6cd9e91" });
  });
  it("needs --out and refuses anything else", () => {
    for (const args of [[], ["--out"], ["--out", "--commit"], ["--url=https://example.com"], ["--out", "x", "--mongo=remote"],
      ["--out", "x", "--commit", "main"], ["--out", "x", "--commit", "abc"], ["--out", "x", "--commit", "6cd9e91; rm -rf x"]]) {
      expect(() => parseProdCheckArgs(args)).toThrow();
    }
  });
});

describe("prod-check database", () => {
  it("derives its own database on the given loopback server", () => {
    expect(checkDatabase(SERVER, "0123abcd")).toBe("mongodb://127.0.0.1:27117/agency_prodcheck_test_0123abcd?directConnection=true");
    expect(checkDatabase("mongodb://localhost:27017/agencyos_test", "ff")).toBe("mongodb://localhost:27017/agency_prodcheck_test_ff");
  });
  it("refuses a server that is remote, has credentials or options, or does not name a test database", () => {
    for (const uri of [undefined, "", "mongodb://db.example.com:27017/agencyos_test", "mongodb+srv://127.0.0.1/agencyos_test",
      "mongodb://user:password@127.0.0.1:27017/agencyos_test", "mongodb://127.0.0.1:27017/agencyos_test?authSource=admin",
      "mongodb://127.0.0.1/agencyos_test", "mongodb://127.0.0.1:27017/agencyos"]) {
      expect(() => checkDatabase(uri, "0123abcd")).toThrow();
    }
  });
  it("only accepts its own database name, so it can never drop another", () => {
    expect(validateProdCheckMongo("mongodb://127.0.0.1:27117/agency_prodcheck_test_0123abcd")).toBe("agency_prodcheck_test_0123abcd");
    for (const uri of [SERVER, "mongodb://127.0.0.1:27117/agencyos", "mongodb://127.0.0.1:27117/agency_prodcheck_test_",
      "mongodb://example.com:27117/agency_prodcheck_test_0123abcd", "mongodb://127.0.0.1:27117/agency_uicheck_test_0123abcd"]) {
      expect(() => validateProdCheckMongo(uri)).toThrow();
    }
  });
});

describe("prod-check environment", () => {
  const input = { uri: checkDatabase(SERVER, "0123abcd"), port: 3100, secret: "ephemeral-test-only", fontMock: "/tmp/fonts.cjs" };
  const parent = { NODE_ENV: "development", PATH: "/usr/bin", AUTH_GITHUB_SECRET: "must-not-copy", OPENAI_API_KEY: "must-not-copy",
    RESEND_API_KEY: "must-not-copy", HTTPS_PROXY: "must-not-copy", MONGODB_URI: "remote", AGENCYOS_GITHUB_OPERATOR_IDS: "1" };

  it("is a production environment with one allowlisted account and no key for any service", () => {
    expect(prodEnvironment({ ...input, parent })).toEqual({
      PATH: "/usr/bin", NODE_ENV: "production", NEXT_TELEMETRY_DISABLED: "1",
      AUTH_URL: "http://127.0.0.1:3100", AUTH_TRUST_HOST: "true", AUTH_SECRET: "ephemeral-test-only",
      MONGODB_URI: input.uri, NEXT_FONT_GOOGLE_MOCKED_RESPONSES: "/tmp/fonts.cjs",
      AGENCYOS_GITHUB_ADMIN_IDS: LISTED_ACCOUNT, AGENCYOS_ENABLE_DEMO_AUTH: "true",
    });
  });
  it("refuses a hosted or CI shell, a foreign database and a bad port", () => {
    for (const hosted of [{ VERCEL: "1" }, { CI: "true" }, { NODE_ENV: "production" }]) {
      expect(() => prodEnvironment({ ...input, parent: { ...parent, ...hosted } })).toThrow(/local/);
    }
    expect(() => prodEnvironment({ ...input, uri: SERVER, parent })).toThrow(/own/);
    expect(() => prodEnvironment({ ...input, port: 0, parent })).toThrow(/port/);
  });
});

describe("prod-check route table", () => {
  const output = [
    "Route (app)                                 Size  First Load JS",
    "┌ ○ /                                      166 B         106 kB",
    "├ ○ /_not-found                            994 B         103 kB",
    "├ ƒ /api/clients/[clientId]                226 B         103 kB",
    "├ ƒ /api/health                            226 B         103 kB",
    "├ ƒ /dashboard                             166 B         106 kB",
    "├ ● /pay/[slug]                            166 B         106 kB",
    "├ ƒ /portal                                166 B         106 kB",
    "└ ƒ /signin                               1.2 kB         111 kB",
    "+ First Load JS shared by all              102 kB",
    "ƒ Middleware                              89.6 kB",
    "○  (Static)   prerendered as static content",
  ].join("\n");

  it("reads each route and how it is served", () => {
    expect(parseRouteTable(output)).toEqual([
      { route: "/", kind: "static" }, { route: "/_not-found", kind: "static" }, { route: "/api/clients/[clientId]", kind: "dynamic" },
      { route: "/api/health", kind: "dynamic" }, { route: "/dashboard", kind: "dynamic" }, { route: "/pay/[slug]", kind: "static" },
      { route: "/portal", kind: "dynamic" }, { route: "/signin", kind: "dynamic" },
    ]);
  });
  it("wants every API route, dashboard page and portal page rendered per request", () => {
    expect(["/api/health", "/api", "/dashboard", "/dashboard/clients/[clientId]", "/portal", "/portal/projects/[projectId]"].every(mustBeDynamic)).toBe(true);
    expect(["/", "/signin", "/pay/thank-you", "/_not-found", "/apiary", "/dashboards"].some(mustBeDynamic)).toBe(false);
    expect(routeTableProblems(parseRouteTable(output))).toEqual([]);
  });
  it("reports a page built once at build time, and a build without the routes it checks", () => {
    const problems = routeTableProblems(parseRouteTable(output.replace("ƒ /dashboard ", "○ /dashboard ").replace("ƒ /api/health", "○ /api/health")));
    expect(problems).toHaveLength(2);
    expect(problems.join(" ")).toMatch(/\/dashboard is built once.*\/api\/health is built once|\/api\/health is built once.*\/dashboard is built once/);
    expect(routeTableProblems([])).toEqual(["/api/health is missing from the build", "/dashboard is missing from the build", "/signin is missing from the build"]);
  });
});

describe("prod-check sessions", () => {
  const config = { environment: "production", demoFlag: "true", adminIds: LISTED_ACCOUNT, operatorIds: undefined };
  // The script is plain JavaScript, so its tokens arrive untyped.
  const identityOf = (token: object, settings = config) => resolveActiveSessionIdentity(token as SignedSessionIdentity, settings);

  it("signs in as the allowlisted account the way src/auth.ts stores a GitHub session", () => {
    expect(identityOf(githubToken(LISTED_ACCOUNT)))
      .toEqual({ id: `github:${LISTED_ACCOUNT}`, role: "admin", tenantId: DEFAULT_TENANT_ID });
  });
  it("uses sessions the app must refuse: an unlisted account, and a demo session on a production build", () => {
    expect(identityOf(githubToken(UNLISTED_ACCOUNT))).toBeNull();
    const seedAdmin = seedUsers.find(user => user.role === "admin")!;
    expect(identityOf(demoToken(seedAdmin))).toBeNull();
    // The same demo token is a real session where demo sign-in is on, so the refusal above is the build's doing.
    expect(identityOf(demoToken(seedAdmin), { ...config, environment: "development" })).toMatchObject({ id: seedAdmin.id, role: "admin" });
  });
  it("reads the seed admin out of the source it builds", () => {
    const source = readFileSync(path.resolve(__dirname, "../auth/seed-users.ts"), "utf8");
    const seedAdmin = seedUsers.find(user => user.role === "admin")!;
    expect(parseSeedAdmin(source)).toEqual({ id: seedAdmin.id, email: seedAdmin.email, password: seedAdmin.password, role: "admin", tenantId: DEFAULT_TENANT_ID });
    expect(() => parseSeedAdmin("export const seedUsers = [];")).toThrow();
  });
});
