import { describe, expect, it, vi } from "vitest";
import { INTEGRATION_IDS, isIntegrationConfigured } from "./registry";

describe("test isolation (vitest.setup.ts)", () => {
  it("starts every test file with no integration connected", () => {
    for (const id of INTEGRATION_IDS) {
      expect(isIntegrationConfigured(id), id).toBe(false);
    }
  });

  it("refuses fetch to any host but loopback", async () => {
    await expect(fetch("https://api.resend.com/emails")).rejects.toThrow(
      "Tests may not reach api.resend.com. Inject a scripted fetch instead.",
    );
    await expect(fetch(new URL("https://example.com/"))).rejects.toThrow(/example\.com/);
  });

  it("lets a test stub fetch for its own duration", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("ok")));
    try {
      expect(await (await fetch("https://example.com/")).text()).toBe("ok");
    } finally {
      vi.unstubAllGlobals();
    }
    await expect(fetch("https://example.com/")).rejects.toThrow(/may not reach/);
  });
});
