import { readFileSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { DEFAULT_TENANT_ID, seedUsers } from "@/lib/auth/seed-users";
import { resolveActiveSessionIdentity, type SignedSessionIdentity } from "@/lib/auth/operator-identity";
import { seedPasswords } from "@/lib/demo/demo-credentials";
import {
  LISTED_ACCOUNT, UNLISTED_ACCOUNT, checkDatabase, demoToken, filesContaining, filesUnder, githubToken,
  parseProdCheckArgs, parseRouteTable, parseSeedAdmin, parseSeedPasswords, prodEnvironment, routeTableProblems, tracedAppFiles,
  validateProdCheckMongo,
} from "../../../scripts/prod-check/config.mjs";

const SERVER = "mongodb://127.0.0.1:27117/agencyos_verify_test?directConnection=true";
const seedSource = readFileSync(path.resolve(__dirname, "../auth/seed-users.ts"), "utf8");
const credentialsSource = readFileSync(path.resolve(__dirname, "../demo/demo-credentials.ts"), "utf8");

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
  // As `next build` prints it when every route is rendered per request.
  const output = [
    "Route (app)                                 Size  First Load JS",
    "┌ ƒ /                                      166 B         106 kB",
    "├ ƒ /_not-found                            994 B         103 kB",
    "├ ƒ /api/clients/[clientId]                226 B         103 kB",
    "├ ƒ /api/health                            226 B         103 kB",
    "├ ƒ /dashboard                             166 B         106 kB",
    "├ ƒ /pay/[slug]                            166 B         106 kB",
    "├ ƒ /portal                                166 B         106 kB",
    "└ ƒ /signin                               1.2 kB         111 kB",
    "+ First Load JS shared by all              102 kB",
    "ƒ Middleware                              89.6 kB",
    "ƒ  (Dynamic)  server-rendered on demand",
  ].join("\n");
  const builtOnce = (route: string, symbol = "○") => output.replace(`ƒ ${route} `, `${symbol} ${route} `);

  it("reads each route and how it is served", () => {
    expect(parseRouteTable(builtOnce("/").replace("ƒ /pay/[slug] ", "● /pay/[slug] "))).toEqual([
      { route: "/", kind: "static" }, { route: "/_not-found", kind: "dynamic" }, { route: "/api/clients/[clientId]", kind: "dynamic" },
      { route: "/api/health", kind: "dynamic" }, { route: "/dashboard", kind: "dynamic" }, { route: "/pay/[slug]", kind: "static" },
      { route: "/portal", kind: "dynamic" }, { route: "/signin", kind: "dynamic" },
    ]);
  });
  it("wants every route rendered per request", () => {
    expect(routeTableProblems(parseRouteTable(output))).toEqual([]);
  });
  // A page built once carries no nonce, so the Content-Security-Policy of src/middleware.ts blocks its scripts.
  it.each(["/", "/_not-found", "/pay/[slug]", "/signin", "/dashboard", "/portal", "/api/health"])(
    "reports %s built once at build time",
    (route) => {
      for (const symbol of ["○", "●"]) {
        expect(routeTableProblems(parseRouteTable(builtOnce(route, symbol)))).toEqual([
          `${route} is built once at build time, not for each request`,
        ]);
      }
    },
  );
  it("reports a build without the routes it checks", () => {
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
  it("reads the seed admin, and its password, out of the source it builds", () => {
    const seedAdmin = seedUsers.find(user => user.role === "admin")!;
    expect(parseSeedAdmin(seedSource, credentialsSource))
      .toEqual({ id: seedAdmin.id, email: seedAdmin.email, password: seedPasswords[seedAdmin.id], role: "admin", tenantId: DEFAULT_TENANT_ID });
    expect(() => parseSeedAdmin("export const seedUsers = [];", credentialsSource)).toThrow(/seed admin/);
    expect(() => parseSeedAdmin(seedSource, 'export const seedPasswords = { "user-other": "x" };')).toThrow(/no password/);
  });
});

describe("prod-check build output", () => {
  it("reads every seed password out of the module that holds them", () => {
    expect(parseSeedPasswords(credentialsSource)).toEqual(seedPasswords);
    expect(() => parseSeedPasswords("export const seedPasswords = {};")).toThrow(/seed passwords/);
  });
  it("searches the build output and the app's own files that the traces deploy, and nothing else", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "prod-check-config-test-"));
    const at = (file: string) => path.join(root, ...file.split("/"));
    const trace = { version: 1, files: ["../../../../package.json", "../../../../src/traced.ts", "../../../../node_modules/pkg/index.js", "../../chunks/1.js"] };
    const serverTrace = { version: 1, files: ["../package.json", "../node_modules/next/server.js", "../src/server-traced.ts"] };
    try {
      for (const [file, text] of Object.entries({
        ".next/next-server.js.nft.json": JSON.stringify(serverTrace),
        ".next/server/app/api/route.js": "const a = \"first-marker\";",
        ".next/server/app/api/route.js.nft.json": JSON.stringify(trace),
        ".next/server/chunks/1.js": "nothing to find",
        ".next/server/chunks/ssr/2.js.map": "{\"sourcesContent\":[\"second-marker\"]}",
        ".next/static/chunks/3.js": "first-marker",
        ".next/cache/webpack/4.pack": "second-marker",
        "package.json": "{}",
        "src/traced.ts": "export const traced = \"second-marker\";",
        "src/server-traced.ts": "export const serverTraced = \"first-marker\";",
        "src/untraced.ts": "export const untraced = \"first-marker\";",
        "node_modules/pkg/index.js": "first-marker",
        "node_modules/next/server.js": "second-marker",
      })) {
        await mkdir(path.dirname(at(file)), { recursive: true });
        await writeFile(at(file), text);
      }
      const built = at(".next");

      const output = await filesUnder(built, ["server", "static"]);
      expect([...output].sort()).toEqual([
        ".next/server/app/api/route.js", ".next/server/app/api/route.js.nft.json", ".next/server/chunks/1.js",
        ".next/server/chunks/ssr/2.js.map", ".next/static/chunks/3.js",
      ].map(at));
      const traced = await tracedAppFiles(built);
      expect([...traced].sort()).toEqual([".next/server/chunks/1.js", "package.json", "src/server-traced.ts", "src/traced.ts"].map(at));
      expect((await filesContaining([...new Set([...output, ...traced])], ["first-marker", "second-marker"])).sort()).toEqual([
        ".next/server/app/api/route.js", ".next/server/chunks/ssr/2.js.map", ".next/static/chunks/3.js", "src/server-traced.ts", "src/traced.ts",
      ].map(at));
      expect(await filesContaining(output, ["absent-marker"])).toEqual([]);
      await expect(filesUnder(built, ["standalone"])).rejects.toThrow(/ENOENT/);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
