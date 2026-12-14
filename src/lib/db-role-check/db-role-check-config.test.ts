import { readFileSync } from "node:fs";
import path from "node:path";
import mongoose from "mongoose";
import { describe, expect, it } from "vitest";
import { pilotConfig } from "@/lib/operator-pilot/store";
import {
  ADMIN_USER, APP_URI_VARIABLE, PILOT_URI_VARIABLE, REPORT_VARIABLE, childEnvironment, documentedCommands, formatStep,
  mongodVersion, parseRoleCheckArgs, refusalStep, roleCheckDatabases, roleCheckUri, roleCheckUsers, scrub, suiteTargets,
  withCommandMonitoring,
} from "../../../scripts/db-role-check/config.mjs";

const ID = "0123456789abcdef";
const databases = roleCheckDatabases(ID);
// Built at run time and shaped like a generated password: base64 with +, / and =.
const secret = Buffer.from([0xfb, 0xff, 0xbf, 0x01, 0x02]).toString("base64");

describe("role check command line", () => {
  it("reads --mongod and --out, with or without =", () => {
    expect(parseRoleCheckArgs(["--mongod=/opt/mongo/bin/mongod", "--out", "/tmp/role-proof"])).toEqual({ mongod: "/opt/mongo/bin/mongod", out: "/tmp/role-proof" });
    expect(parseRoleCheckArgs(["--mongod", "/opt/mongod", "--out=/tmp/x"])).toEqual({ mongod: "/opt/mongod", out: "/tmp/x" });
    expect(parseRoleCheckArgs(["--mongod=/opt/mongod"])).toEqual({ mongod: "/opt/mongod", out: undefined });
  });
  it("needs --mongod, and refuses unknown options, missing values and connection strings", () => {
    for (const args of [[], ["--out", "/tmp/x"], ["--mongod"], ["--mongod", "--out"], ["--mongod=/m", "--port=27017"], ["--mongod=/m", "mongodb://127.0.0.1:27017/x"]]) {
      expect(() => parseRoleCheckArgs(args)).toThrow();
    }
  });
  it("accepts MongoDB 8.0 only", () => {
    expect(mongodVersion("db version v8.0.40\nBuild Info: {}\n")).toBe("8.0.40");
    expect(() => mongodVersion("db version v7.0.14\n")).toThrow(/8\.0/);
    expect(() => mongodVersion("db version v8.2.1\n")).toThrow(/8\.0/);
    expect(() => mongodVersion("something else")).toThrow(/version/);
  });
});

describe("role check databases and users", () => {
  it("names three test databases of its own per run", () => {
    expect(databases).toEqual({
      core: "agencyos_rolecheck_test_0123456789abcdef",
      pilot: "agencyos_pilot_rolecheck_test_0123456789abcdef",
      restore: "agencyos_rolecheck_test_0123456789abcdef_restore",
    });
    for (const id of ["", "0123", "0123456789ABCDEF", "0123456789abcdeg"]) expect(() => roleCheckDatabases(id)).toThrow();
  });
  it("gives the operator pilot a database it accepts", () => {
    const env = {
      AGENCYOS_OPERATOR_PILOT: "true", NODE_ENV: "test",
      MONGODB_URI: roleCheckUri({ port: 40000, database: databases.core, user: "rolecheck_app", password: secret }),
      AGENCYOS_OPERATOR_PILOT_MONGODB_URI: roleCheckUri({ port: 40000, database: databases.pilot, user: "rolecheck_pilot", password: secret }),
    };
    expect(pilotConfig(env).name).toBe(databases.pilot);
  });
  it("gives each user one role on one database, as docs/data-safety.md says", () => {
    expect(roleCheckUsers(databases).map(({ key, database, roles }) => [key, database, roles])).toEqual([
      ["app", databases.core, [{ role: "readWrite", db: databases.core }]],
      ["pilot", databases.pilot, [{ role: "readWrite", db: databases.pilot }]],
      ["backup", databases.core, [{ role: "read", db: databases.core }]],
      ["restore", databases.restore, [{ role: "readWrite", db: databases.restore }]],
    ]);
    expect(ADMIN_USER.roles.every((role) => role.db === "admin")).toBe(true);
  });
});

describe("role check connection strings", () => {
  it("percent-encodes the credentials so the driver reads them back unchanged", () => {
    const uri = roleCheckUri({ port: 40000, database: databases.core, user: "rolecheck_app", password: secret });
    expect(uri).not.toContain(secret);
    const { options } = new mongoose.mongo.MongoClient(uri);
    expect(options.credentials).toMatchObject({ username: "rolecheck_app", password: secret, source: "admin" });
    expect(options.dbName).toBe(databases.core);
    expect(options.hosts.map(String)).toEqual(["127.0.0.1:40000"]);
  });
  it("leaves the credentials out when there are none, and refuses half of them, a foreign database or a bad port", () => {
    expect(roleCheckUri({ port: 40000, database: databases.core })).toBe(`mongodb://127.0.0.1:40000/${databases.core}?directConnection=true`);
    expect(() => roleCheckUri({ port: 40000, user: "rolecheck_app" })).toThrow();
    expect(() => roleCheckUri({ port: 40000, password: secret })).toThrow();
    expect(() => roleCheckUri({ port: 40000, database: "agencyos" })).toThrow(/own/);
    expect(() => roleCheckUri({ port: 0 })).toThrow(/port/);
  });
  it("switches command monitoring on in the connection string", () => {
    expect(withCommandMonitoring("mongodb://127.0.0.1:1/db?authSource=admin")).toBe("mongodb://127.0.0.1:1/db?authSource=admin&monitorCommands=true");
    expect(withCommandMonitoring("mongodb://127.0.0.1:1/db")).toBe("mongodb://127.0.0.1:1/db?monitorCommands=true");
  });
});

describe("role check suite opt-in", () => {
  const app = roleCheckUri({ port: 40000, database: databases.core, user: "rolecheck_app", password: secret });
  const pilot = roleCheckUri({ port: 40000, database: databases.pilot, user: "rolecheck_pilot", password: secret });
  const env = { [APP_URI_VARIABLE]: app, [PILOT_URI_VARIABLE]: pilot, [REPORT_VARIABLE]: "/tmp/commands.json" };

  it("is off unless the role check set its variables, whatever MONGODB_TEST_URI says", () => {
    expect(suiteTargets({ MONGODB_TEST_URI: "mongodb://127.0.0.1:27117/agencyos_verify_test" })).toBeNull();
    expect(suiteTargets(env)).toEqual({ appUri: app, pilotUri: pilot, report: "/tmp/commands.json" });
  });
  it("refuses part of the variables, a remote host, no credentials or a database not its own", () => {
    const refused = [
      { [APP_URI_VARIABLE]: app },
      { ...env, [APP_URI_VARIABLE]: app.replace("127.0.0.1", "db.example.com") },
      { ...env, [APP_URI_VARIABLE]: roleCheckUri({ port: 40000, database: databases.core }) },
      { ...env, [APP_URI_VARIABLE]: pilot },
      { ...env, [PILOT_URI_VARIABLE]: app },
      { ...env, [APP_URI_VARIABLE]: app.replace(databases.core, "agencyos") },
      { ...env, [APP_URI_VARIABLE]: "not a connection string" },
    ];
    for (const candidate of refused) expect(() => suiteTargets(candidate)).toThrow();
  });
});

describe("the document's command table", () => {
  it("is read from docs/data-safety.md, without the words in parentheses", () => {
    const markdown = readFileSync(path.join(process.cwd(), "docs/data-safety.md"), "utf8");
    const { commands, stages } = documentedCommands(markdown);
    expect(commands).toEqual(expect.arrayContaining(["find", "getMore", "aggregate", "insert", "update", "findAndModify", "delete", "create", "createIndexes", "listCollections", "listIndexes", "commitTransaction", "abortTransaction", "ping", "hello", "isMaster", "endSessions"]));
    expect(commands).not.toContain("countDocuments");
    expect(stages).toEqual(["$count", "$group", "$match"]);
  });
  it("fails when the table is gone", () => {
    expect(() => documentedCommands("# Data safety\n\n### Something else\n")).toThrow(/table/);
  });
});

describe("role check output", () => {
  it("passes a child only the path, home and temporary folder, and what it is given", () => {
    const parent = { PATH: "/usr/bin", HOME: "/home/someone", TMPDIR: "/tmp/x", MONGODB_TEST_URI: "mongodb://127.0.0.1:27117/t", OPENAI_API_KEY: "must-not-copy", HTTPS_PROXY: "must-not-copy" };
    expect(childEnvironment(parent, { NO_COLOR: "1" })).toEqual({ PATH: "/usr/bin", HOME: "/home/someone", TMPDIR: "/tmp/x", NO_COLOR: "1" });
  });
  it("removes connection strings, passwords in both spellings, hosts and loopback addresses", () => {
    const text = `uri ${roleCheckUri({ port: 40000, database: databases.core, user: "rolecheck_app", password: secret })} raw ${secret} encoded ${encodeURIComponent(secret)} on box-7 at 127.0.0.1:40000 and localhost:40000 and [::1]:40000`;
    const clean = scrub(text, { secrets: [secret], hosts: ["box-7"] });
    expect(clean).toBe("uri <connection string> raw <secret> encoded <secret> on <host> at <host> and <host> and <host>");
  });
  it("passes a refusal only with MongoDB's not-authorized code, and prints class and code only", () => {
    const refused = new mongoose.mongo.MongoServerError({ message: "not authorized on 127.0.0.1:40000", code: 13 });
    expect(refusalStep("read", { error: refused })).toEqual({ name: "read", ok: true, expected: "refused (code 13)", seen: "MongoServerError (code 13)" });
    expect(refusalStep("read", { error: new mongoose.mongo.MongoServerError({ message: "x", code: 18 }) }).ok).toBe(false);
    expect(refusalStep("read", { value: null })).toMatchObject({ ok: false, seen: "allowed" });
    expect(formatStep(refusalStep("read", { value: null }))).toBe("FAIL read: expected refused (code 13); saw allowed");
    expect(formatStep(refusalStep("read", { error: refused }))).toBe("PASS read: expected refused (code 13); saw MongoServerError (code 13)");
  });
});
