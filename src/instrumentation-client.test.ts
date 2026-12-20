import { config } from "zod";
import { describe, expect, it } from "vitest";

describe("instrumentation-client", () => {
  it("turns off Zod's eval probe, which the page's Content-Security-Policy would report", async () => {
    await import("./instrumentation-client");

    expect(config().jitless).toBe(true);
  });
});
