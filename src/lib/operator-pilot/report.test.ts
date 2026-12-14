import { afterEach, describe, expect, it, vi } from "vitest";
import { DraftSuggesterUnavailable } from "./draft-suggester";
import { PilotFault, reportPilotFailure } from "./report";
import { PilotStorageError, pilotConfig } from "./store";

const secret = "mongodb+srv://pilot:hunter2@cluster0.example.test/agencyos_pilot_local";
const logged = () => {
  const spy = vi.spyOn(console, "error").mockImplementation(() => undefined);
  return () => spy.mock.calls.map((call) => call.join(" "));
};
afterEach(() => { vi.restoreAllMocks(); });

describe("pilot failure log", () => {
  it("writes one tagged line with the messages AgencyOS wrote itself", () => {
    const lines = logged();
    reportPilotFailure("GET leads", new PilotStorageError("Configure only one pilot database mode"));
    reportPilotFailure("AI draft setup", new DraftSuggesterUnavailable("OPENAI_API_KEY is required in the server environment"));
    reportPilotFailure("AI draft request", new PilotFault("Model invocation deadline exceeded"));
    expect(lines()).toEqual([
      "[operator-pilot] GET leads: PilotStorageError: Configure only one pilot database mode",
      "[operator-pilot] AI draft setup: DraftSuggesterUnavailable: OPENAI_API_KEY is required in the server environment",
      "[operator-pilot] AI draft request: PilotFault: Model invocation deadline exceeded",
    ]);
  });

  it("names a driver or provider error by class, code and status, and never prints its message", () => {
    const lines = logged();
    const driver = Object.assign(new Error(`connect failed for ${secret}`), { name: "MongoServerSelectionError", code: "ECONNREFUSED" });
    reportPilotFailure("lead page", new PilotStorageError("Pilot database unavailable", { cause: driver }));
    const provider = Object.assign(new Error("Incorrect API key provided: sk-synthetic-secret"), {
      name: "AI_APICallError", statusCode: 401, responseBody: "sk-synthetic-secret", url: "https://api.openai.com/v1/responses",
    });
    reportPilotFailure("AI draft request", new Error("wrapped: sk-synthetic-secret", { cause: provider }));
    reportPilotFailure("PATCH lead", Object.assign(new Error(secret), { name: "MongoServerError", code: 13 }));
    expect(lines()).toEqual([
      "[operator-pilot] lead page: PilotStorageError: Pilot database unavailable <- MongoServerSelectionError code ECONNREFUSED",
      "[operator-pilot] AI draft request: Error <- AI_APICallError status 401",
      "[operator-pilot] PATCH lead: MongoServerError code 13",
    ]);
    expect(lines().join("\n")).not.toMatch(/hunter2|example\.test|sk-synthetic|api\.openai\.com/);
  });

  it("does not trust an error's own name or code to be harmless", () => {
    const lines = logged();
    reportPilotFailure("GET lead", Object.assign(new Error("x"), { name: `Oops ${secret}`, code: `E ${secret}`, statusCode: "401 hunter2" }));
    reportPilotFailure("GET lead", secret);
    reportPilotFailure("GET lead", undefined);
    const loop: Error & { cause?: unknown } = new Error("a");
    loop.cause = loop;
    reportPilotFailure("GET lead", loop);
    expect(lines()).toEqual([
      "[operator-pilot] GET lead: Error",
      "[operator-pilot] GET lead: non-error string",
      "[operator-pilot] GET lead: unknown",
      "[operator-pilot] GET lead: Error <- Error <- Error <- Error",
    ]);
  });

  it("does not let a host name through as a class name or a code", () => {
    const lines = logged();
    const host = "cluster0.abcde.example.test";
    reportPilotFailure("GET lead", Object.assign(new Error("x"), { name: host, code: host, statusCode: `${host}:27017` }));
    reportPilotFailure("GET lead", Object.assign(new Error("x"), { name: "MongoNetworkError", code: "ECONNRESET", statusCode: 503 }));
    expect(lines()).toEqual([
      "[operator-pilot] GET lead: Error",
      "[operator-pilot] GET lead: MongoNetworkError code ECONNRESET status 503",
    ]);
  });

  it("gets a safe, specific reason from every pilot database configuration failure", () => {
    const on = { AGENCYOS_OPERATOR_PILOT: "true" };
    const core = "mongodb://localhost:27017/agencyos_core";
    for (const [env, message] of [
      [{}, "Operator pilot disabled"],
      [on, "The core database configuration is required"],
      [{ ...on, MONGODB_URI: core }, "The pilot requires an explicit agencyos_pilot_* database distinct from the core database"],
      [{ ...on, MONGODB_URI: core, AGENCYOS_OPERATOR_PILOT_MONGODB_URI: secret, AGENCYOS_OPERATOR_PILOT_SHARED_REHEARSAL_DB: "agencyos_pilot_pr32" }, "Configure only one pilot database mode"],
      [{ ...on, MONGODB_URI: core, AGENCYOS_OPERATOR_PILOT_SHARED_REHEARSAL_DB: "agencyos_pilot_pr32" }, "Shared rehearsal requires a distinct PR database and authenticated synthetic Preview"],
    ] as const) {
      const failure = (() => { try { pilotConfig(env); } catch (error) { return error; } })();
      expect(failure).toBeInstanceOf(PilotStorageError);
      expect((failure as Error).message).toBe(message);
    }
  });
});
