import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { seedUsers, SEED_CLIENT_ID } from "@/lib/auth/seed-users";
import { seedPasswords } from "@/lib/demo/demo-credentials";
import {
  PROFILES, checkDatabases, checkEnvironment, parseCheckArgs, parseSeedUsers, selectStates, validateCheckMongo,
} from "../../../scripts/ui-check/config.mjs";
import { STATES } from "../../../scripts/ui-check/states.mjs";

const SERVER = "mongodb://127.0.0.1:27117/agencyos_verify_test?directConnection=true";

describe("ui-check command line", () => {
  it("reads the documented options", () => {
    expect(parseCheckArgs(["--out", "/tmp/report", "--only", "portal", "--chromium=/opt/chromium", "--no-sandbox", "--themes=light", "--viewports=phone,desktop"]))
      .toMatchObject({ out: "/tmp/report", only: "portal", chromium: "/opt/chromium", noSandbox: true, selfTest: false, themes: ["light"], viewports: ["phone", "desktop"] });
    expect(parseCheckArgs(["--out=/tmp/report"])).toMatchObject({ out: "/tmp/report", themes: ["dark", "light"], viewports: ["desktop", "phone"], noSandbox: false });
  });
  it("needs --out unless it is the self-test", () => {
    expect(() => parseCheckArgs([])).toThrow(/--out/);
    expect(parseCheckArgs(["--self-test"])).toMatchObject({ selfTest: true, out: undefined });
  });
  it("refuses unknown options, missing values and unknown themes or viewports", () => {
    for (const args of [["--url=https://example.com"], ["--mongo=remote"], ["--out"], ["--out", "--only"], ["--out", "x", "--themes=blue"], ["--out", "x", "--viewports="], ["--out", "x", "--chromium"]]) {
      expect(() => parseCheckArgs(args)).toThrow();
    }
  });
});

describe("ui-check databases", () => {
  it("derives its own two databases on the given loopback server", () => {
    expect(checkDatabases(SERVER, "0123abcd")).toEqual({
      uri: "mongodb://127.0.0.1:27117/agency_uicheck_test_0123abcd?directConnection=true",
      pilotUri: "mongodb://127.0.0.1:27117/agencyos_pilot_uicheck_test_0123abcd?directConnection=true",
    });
    expect(checkDatabases("mongodb://localhost:27017/agencyos_test", "ff").uri).toBe("mongodb://localhost:27017/agency_uicheck_test_ff");
  });
  it("refuses a server that is remote, has credentials or options, or does not name a test database", () => {
    for (const uri of [undefined, "", "mongodb://db.example.com:27017/agencyos_test", "mongodb+srv://127.0.0.1/agencyos_test", "mongodb://user:password@127.0.0.1:27017/agencyos_test",
      "mongodb://127.0.0.1:27017/agencyos_test?authSource=admin", "mongodb://127.0.0.1/agencyos_test", "mongodb://127.0.0.1:27017/agencyos"]) {
      expect(() => checkDatabases(uri, "0123abcd")).toThrow();
    }
  });
  it("only accepts its own database names", () => {
    expect(validateCheckMongo("mongodb://127.0.0.1:27117/agency_uicheck_test_0123abcd")).toBe("agency_uicheck_test_0123abcd");
    expect(validateCheckMongo("mongodb://127.0.0.1:27117/agencyos_pilot_uicheck_test_0123abcd?directConnection=true")).toBe("agencyos_pilot_uicheck_test_0123abcd");
    for (const uri of [SERVER, "mongodb://127.0.0.1:27117/agencyos", "mongodb://127.0.0.1:27117/agency_uicheck_test_", "mongodb://example.com:27117/agency_uicheck_test_0123abcd", "mongodb://127.0.0.1:27117/agency_demo_test_0123abcd"]) {
      expect(() => validateCheckMongo(uri)).toThrow();
    }
  });
  it("gives the operator pilot a database name it accepts", () => {
    const { pilotUri } = checkDatabases(SERVER, "0123456789abcdef");
    expect(validateCheckMongo(pilotUri)).toMatch(/^agencyos_pilot_[a-z0-9_]{1,35}$/);
  });
});

describe("ui-check app environment", () => {
  const databases = checkDatabases(SERVER, "0123abcd");
  const input = { ...databases, port: 3100, secret: "ephemeral-test-only", fontMock: "/tmp/fonts.cjs" };
  const parent = { NODE_ENV: "development", PATH: "/usr/bin", AUTH_GITHUB_SECRET: "must-not-copy", OPENAI_API_KEY: "must-not-copy", HTTPS_PROXY: "must-not-copy", MONGODB_URI: "remote" };

  it("builds an allowlisted environment without inherited keys, proxies or databases", () => {
    const env = checkEnvironment({ ...input, profile: "standard", parent });
    expect(env).toMatchObject({ NODE_ENV: "development", AGENCYOS_ENABLE_DEMO_AUTH: "true", AUTH_URL: "http://localhost:3100", MONGODB_URI: databases.uri, AGENCYOS_OPERATOR_PILOT: "true", AGENCYOS_OPERATOR_PILOT_MONGODB_URI: databases.pilotUri });
    for (const name of ["OPENAI_API_KEY", "HTTPS_PROXY", "AUTH_GITHUB_SECRET", "AGENCYOS_DRY_RUN_WORKFLOW", "AGENCYOS_OPERATOR_PILOT_AI_DRAFT", "AGENCYOS_OPERATOR_PILOT_REAL_LEADS"]) {
      expect(env).not.toHaveProperty(name);
    }
  });
  it("starts the dry-run profile without the operator pilot and with placeholder GitHub values only", () => {
    const env = checkEnvironment({ ...input, profile: "dry-run", parent });
    expect(env).toMatchObject({ AGENCYOS_DRY_RUN_WORKFLOW: "true", AUTH_GITHUB_ID: "ui-check-placeholder", AUTH_GITHUB_SECRET: "ui-check-placeholder" });
    expect(env).not.toHaveProperty("AGENCYOS_OPERATOR_PILOT");
    expect(env).not.toHaveProperty("AGENCYOS_OPERATOR_PILOT_MONGODB_URI");
  });
  it("refuses hosted or production shells, foreign databases and unknown profiles", () => {
    for (const shell of [{ NODE_ENV: "production" }, { NODE_ENV: "development", VERCEL: "1" }, { NODE_ENV: "development", CI: "true" }]) {
      expect(() => checkEnvironment({ ...input, profile: "standard", parent: shell })).toThrow(/local/);
    }
    expect(() => checkEnvironment({ ...input, uri: SERVER, profile: "standard", parent })).toThrow(/own/);
    expect(() => checkEnvironment({ ...input, pilotUri: SERVER, profile: "standard", parent })).toThrow(/own/);
    expect(() => checkEnvironment({ ...input, profile: "production", parent })).toThrow(/profile/);
    expect(() => checkEnvironment({ ...input, port: 0, profile: "standard", parent })).toThrow(/port/);
  });
});

describe("ui-check seed accounts", () => {
  const source = readFileSync(path.resolve(__dirname, "../auth/seed-users.ts"), "utf8");
  const credentialsSource = readFileSync(path.resolve(__dirname, "../demo/demo-credentials.ts"), "utf8");

  it("reads the operator, the client and the seed Client id from the source files", () => {
    const operator = seedUsers.find((user) => user.role === "agent-operator")!;
    const client = seedUsers.find((user) => user.role === "client")!;
    expect(parseSeedUsers(source, credentialsSource)).toEqual({
      operator: { email: operator.email, password: seedPasswords[operator.id], role: operator.role },
      client: { email: client.email, password: seedPasswords[client.id], role: client.role },
      clientId: SEED_CLIENT_ID,
    });
  });
  it("fails loudly when the files no longer have them", () => {
    expect(() => parseSeedUsers("export const seedUsers = [];", credentialsSource)).toThrow(/seed operator/);
    expect(() => parseSeedUsers(source, 'export const seedPasswords = { "user-admin": "x" };')).toThrow(/seed operator/);
  });
});

describe("ui-check page states", () => {
  it("names every state once and gives each what the runner needs", () => {
    const names = STATES.map((state) => state.name);
    expect(new Set(names).size).toBe(names.length);
    for (const state of STATES) {
      expect(state.name).toMatch(/^[a-z0-9-]+$/);
      expect(["visitor", "operator", "client"]).toContain(state.as);
      expect(["string", "function"]).toContain(typeof state.path);
      expect(typeof state.ready).toBe("function");
      expect(Object.keys(PROFILES)).toContain(state.profile ?? "standard");
    }
  });
  it("covers the empty lists before the states that create data", () => {
    const names = STATES.map((state) => state.name);
    const firstSetup = STATES.findIndex((state) => state.setup);
    for (const empty of ["audit-log-empty", "clients-empty", "gates-empty", "pilot-empty"]) expect(names.indexOf(empty)).toBeLessThan(firstSetup);
    // The seed Client is created when the client first opens the portal.
    expect(names.indexOf("clients-empty")).toBeLessThan(STATES.findIndex((state) => state.as === "client"));
  });
  it("selects by a part of the name and refuses a text that matches nothing", () => {
    expect(selectStates(STATES, undefined)).toHaveLength(STATES.length);
    const portal = selectStates(STATES, "portal").map((state) => state.name);
    expect(portal.length).toBeGreaterThan(1);
    expect(portal.every((name) => name.includes("portal"))).toBe(true);
    expect(() => selectStates(STATES, "no-such-state")).toThrow(/no-such-state/);
  });
  it("selects the states that match any part of a comma-separated list", () => {
    const names = selectStates(STATES, "gates-denied, connections").map((state) => state.name);
    const expected = STATES.map((state) => state.name).filter((name) => name === "gates-denied" || name.includes("connections"));
    expect(expected).toContain("gates-denied");
    expect(expected).toContain("connections");
    expect(names).toEqual(expected);
  });
});
