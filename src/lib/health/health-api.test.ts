import { describe, expect, it, vi } from "vitest";
import { handleHealthRequest } from "./health-api";

describe("handleHealthRequest", () => {
  it("answers 200 with the status only when the check is ok", async () => {
    const result = await handleHealthRequest({ status: async () => "ok" }, vi.fn());

    expect(result).toEqual({ status: 200, body: { status: "ok" } });
  });

  it("answers 503 with the status only when the check is unavailable", async () => {
    const result = await handleHealthRequest({ status: async () => "unavailable" }, vi.fn());

    expect(result).toEqual({ status: 503, body: { status: "unavailable" } });
  });

  it("answers 503 and reports once when the check itself throws", async () => {
    const failure = new Error("unexpected");
    const report = vi.fn();

    const result = await handleHealthRequest({ status: () => Promise.reject(failure) }, report);

    expect(result).toEqual({ status: 503, body: { status: "unavailable" } });
    expect(report).toHaveBeenCalledTimes(1);
    expect(report).toHaveBeenCalledWith(failure);
  });

  it("still answers 503 when writing the log line fails too", async () => {
    const result = await handleHealthRequest(
      { status: () => Promise.reject(new Error("unexpected")) },
      () => { throw new Error("log write failed"); },
    );

    expect(result).toEqual({ status: 503, body: { status: "unavailable" } });
  });
});
