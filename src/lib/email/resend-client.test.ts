import { describe, expect, it } from "vitest";
import { IntegrationError } from "@/lib/integrations/errors";
import { ResendClientError } from "./resend-client";
import { createInMemoryResendClient } from "./resend-client.fake";

describe("createInMemoryResendClient", () => {
  it("records sent emails and returns ids", async () => {
    const resend = createInMemoryResendClient();

    const result = await resend.sendEmail({
      to: "lead@example.com",
      subject: "Welcome",
      body: "Hello",
      clientId: "client-1",
    });

    expect(result.id).toBe("resend_1");
    expect(resend.sendCount()).toBe(1);
    expect(resend.sent[0]?.to).toBe("lead@example.com");
  });

  it("rejects invalid recipients", async () => {
    const resend = createInMemoryResendClient();

    await expect(
      resend.sendEmail({
        to: "not-an-email",
        subject: "x",
        body: "y",
      }),
    ).rejects.toBeInstanceOf(ResendClientError);
  });
});

describe("ResendClientError", () => {
  it("is an integration failure of the resend service that keeps Resend's error name", () => {
    const error = new ResendClientError("refused", {
      status: 401,
      code: "restricted_api_key",
    });

    expect(error).toBeInstanceOf(IntegrationError);
    expect(error).toMatchObject({
      name: "ResendClientError",
      service: "resend",
      status: 401,
      outcome: "not_performed",
      code: "restricted_api_key",
    });
    expect(new ResendClientError("plain").code).toBeUndefined();
  });
});
