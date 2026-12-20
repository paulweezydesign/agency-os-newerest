import { describe, expect, it } from "vitest";
import { IntegrationNotConfiguredError } from "./errors";
import {
  INTEGRATION_IDS,
  INTEGRATIONS,
  describeIntegration,
  isIntegrationConfigured,
  listIntegrations,
  notConfiguredError,
  readIntegration,
  requireIntegration,
} from "./registry";

describe("integration registry", () => {
  it("treats every service as not connected in an empty environment", () => {
    for (const status of listIntegrations({})) {
      expect(status.configured).toBe(false);
      expect(status.missing.length).toBeGreaterThan(0);
    }
    expect(listIntegrations({}).map((status) => status.id)).toEqual(INTEGRATION_IDS);
  });

  it("connects a service only when every required variable is set", () => {
    expect(isIntegrationConfigured("resend", { RESEND_API_KEY: "re_test" })).toBe(false);
    expect(readIntegration("resend", { RESEND_API_KEY: "re_test" })).toEqual({
      configured: false,
      missing: ["AGENCYOS_EMAIL_FROM"],
    });

    expect(
      readIntegration("resend", {
        RESEND_API_KEY: " re_test ",
        AGENCYOS_EMAIL_FROM: "AgencyOS <ops@agency.test>",
        AGENCYOS_EMAIL_REPLY_TO: "reply@agency.test",
      }),
    ).toEqual({
      configured: true,
      values: {
        RESEND_API_KEY: "re_test",
        AGENCYOS_EMAIL_FROM: "AgencyOS <ops@agency.test>",
        AGENCYOS_EMAIL_REPLY_TO: "reply@agency.test",
      },
    });
  });

  it("counts a blank or whitespace value as missing", () => {
    expect(readIntegration("exa", { EXA_API_KEY: "   " })).toEqual({
      configured: false,
      missing: ["EXA_API_KEY"],
    });
    expect(readIntegration("exa", { EXA_API_KEY: "" }).configured).toBe(false);
  });

  it("leaves unset optional variables out of the values", () => {
    const result = readIntegration("slack", { SLACK_BOT_TOKEN: "xoxb-test" });
    expect(result).toEqual({ configured: true, values: { SLACK_BOT_TOKEN: "xoxb-test" } });
  });

  it("accepts an alternative variable and stores it under the first name", () => {
    expect(
      readIntegration("stripe", { STRIPE_SECRET_KEY: "sk_test_1", AUTH_URL: "https://app.agency.test" }),
    ).toEqual({
      configured: true,
      values: { STRIPE_SECRET_KEY: "sk_test_1", AGENCYOS_APP_URL: "https://app.agency.test" },
    });
    expect(
      readIntegration("stripe", {
        STRIPE_SECRET_KEY: "sk_test_1",
        AGENCYOS_APP_URL: "https://pay.agency.test",
        AUTH_URL: "https://app.agency.test",
      }),
    ).toMatchObject({ values: { AGENCYOS_APP_URL: "https://pay.agency.test" } });
    expect(readIntegration("stripe", { STRIPE_SECRET_KEY: "sk_test_1" })).toEqual({
      configured: false,
      missing: ["AGENCYOS_APP_URL (or AUTH_URL)"],
    });
  });

  it("raises a not-connected error that names variables and never values", () => {
    const env = { LINEAR_API_KEY: "lin_api_secret_value" };
    const error = notConfiguredError("linear", env);
    expect(error).toBeInstanceOf(IntegrationNotConfiguredError);
    expect(error.service).toBe("linear");
    expect(error.missing).toEqual(["LINEAR_TEAM_ID"]);
    expect(error.outcome).toBe("not_performed");
    expect(error.retryable).toBe(false);
    expect(error.message).toBe(
      "Tracker mirror (Linear) is not connected. Set LINEAR_TEAM_ID in the server environment.",
    );
    expect(error.message).not.toContain("lin_api_secret_value");
    expect(() => requireIntegration("linear", env)).toThrow(IntegrationNotConfiguredError);
  });

  it("returns the values when the service is connected", () => {
    expect(requireIntegration("figma", { FIGMA_ACCESS_TOKEN: "figd_test" })).toEqual({
      FIGMA_ACCESS_TOKEN: "figd_test",
    });
  });

  it("describes a service for the connections page without exposing values", () => {
    const status = describeIntegration("monday", {
      MONDAY_API_TOKEN: "monday-secret-token",
      MONDAY_BOARD_ID: "123",
    });
    expect(status).toMatchObject({
      id: "monday",
      label: INTEGRATIONS.monday.label,
      configured: true,
      missing: [],
    });
    expect(status.variables.required).toEqual(["MONDAY_API_TOKEN", "MONDAY_BOARD_ID"]);
    expect(status.variables.optional).toContain("MONDAY_STATUS_COLUMN_ID");
    expect(JSON.stringify(status)).not.toContain("monday-secret-token");
  });

  it("says agent chat uses the OpenAI key only when LLM_PROVIDER is openai", () => {
    expect(describeIntegration("openai", {}).purpose).toBe(
      "Runs draft suggestions and the knowledge base's embeddings. Agent chat uses it only when LLM_PROVIDER is openai, the default.",
    );
  });

  it("uses each variable name for one purpose only", () => {
    const owners = new Map<string, string>();
    for (const id of INTEGRATION_IDS) {
      const definition = INTEGRATIONS[id];
      const names = [
        ...definition.required.flatMap((spec) => (typeof spec === "string" ? [spec] : [...spec])),
        ...("optional" in definition ? definition.optional : []),
      ];
      for (const name of names) {
        expect(owners.get(name), `${name} is declared by ${owners.get(name)} and ${id}`).toBeUndefined();
        owners.set(name, id);
      }
    }
  });
});
