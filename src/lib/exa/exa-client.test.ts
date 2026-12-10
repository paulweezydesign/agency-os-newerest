import { describe, expect, it } from "vitest";
import { IntegrationError } from "@/lib/integrations/errors";
import { ExaClientError } from "./exa-client";
import { createInMemoryExaClient } from "./exa-client.fake";

describe("createInMemoryExaClient", () => {
  it("returns seeded results and records queries", async () => {
    const exa = createInMemoryExaClient([
      {
        title: "Lead scoring guide",
        url: "https://example.com/leads",
        snippet: "Score leads before nurture.",
      },
    ]);

    const results = await exa.search({ query: "lead", numResults: 3 });

    expect(results).toHaveLength(1);
    expect(results[0]?.url).toBe("https://example.com/leads");
    expect(exa.queries).toEqual(["lead"]);
  });

  it("rejects empty queries", async () => {
    const exa = createInMemoryExaClient();
    await expect(exa.search({ query: "   " })).rejects.toBeInstanceOf(
      ExaClientError,
    );
  });
});

describe("ExaClientError", () => {
  it("is an integration error for Exa that defaults to not performed", () => {
    const error = new ExaClientError("query is required");

    expect(error).toBeInstanceOf(IntegrationError);
    expect(error).toMatchObject({
      name: "ExaClientError",
      message: "query is required",
      service: "exa",
      outcome: "not_performed",
      retryable: false,
    });
  });
});
