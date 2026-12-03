import { describe, expect, it } from "vitest";
import { assertTestDatabaseUri, checkTestDatabaseUri, isAllowedTestDatabaseUri } from "./test-database";

const atlas = "mongodb+srv://tester:secret@cluster0.abcde.mongodb.net/agencyos_test?retryWrites=true&w=majority";
const optIn = { MONGODB_TEST_ALLOW_ATLAS: "1" };

describe("checkTestDatabaseUri", () => {
  it("allows a local test database", () => {
    expect(isAllowedTestDatabaseUri("mongodb://127.0.0.1:27038/agencyos_agent_run_test?replicaSet=rs0&directConnection=true", {})).toBe(true);
    expect(isAllowedTestDatabaseUri("mongodb://localhost:27017/agency30_test_suite", {})).toBe(true);
  });

  it("allows an Atlas test database only with the explicit opt-in", () => {
    expect(isAllowedTestDatabaseUri(atlas, {})).toBe(false);
    expect(checkTestDatabaseUri(atlas, {})).toEqual({ allowed: false, reason: "Atlas test databases also need MONGODB_TEST_ALLOW_ATLAS=1" });
    expect(isAllowedTestDatabaseUri(atlas, optIn)).toBe(true);
  });

  it("refuses a database name without \"test\", local or Atlas", () => {
    expect(isAllowedTestDatabaseUri("mongodb://127.0.0.1:27017/agencyos", {})).toBe(false);
    expect(isAllowedTestDatabaseUri("mongodb+srv://u:p@cluster0.abcde.mongodb.net/agencyos?retryWrites=true", optIn)).toBe(false);
    expect(isAllowedTestDatabaseUri("mongodb+srv://u:p@cluster0.abcde.mongodb.net/?retryWrites=true", optIn)).toBe(false);
  });

  it("does not count \"test\" in the query or host as the database name", () => {
    expect(isAllowedTestDatabaseUri("mongodb://127.0.0.1:27017/agencyos?appName=test", {})).toBe(false);
    expect(isAllowedTestDatabaseUri("mongodb+srv://u:p@test.abcde.mongodb.net/agencyos", optIn)).toBe(false);
  });

  it("refuses other remote hosts even with the opt-in", () => {
    expect(isAllowedTestDatabaseUri("mongodb://db.example.com:27017/agencyos_test", optIn)).toBe(false);
    expect(isAllowedTestDatabaseUri("mongodb+srv://u:p@cluster0.mongodb.net.example.com/agencyos_test", optIn)).toBe(false);
  });

  it("refuses a missing or unreadable address", () => {
    expect(isAllowedTestDatabaseUri(undefined, optIn)).toBe(false);
    expect(isAllowedTestDatabaseUri("not a uri", optIn)).toBe(false);
  });

  it("throws the reason from assertTestDatabaseUri", () => {
    expect(() => assertTestDatabaseUri(atlas, {})).toThrow("MONGODB_TEST_ALLOW_ATLAS=1");
    expect(() => assertTestDatabaseUri(atlas, optIn)).not.toThrow();
  });
});
