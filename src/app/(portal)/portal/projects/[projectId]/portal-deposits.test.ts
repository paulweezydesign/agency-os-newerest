import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { DepositRequest } from "@/lib/stripe/deposit-request-schemas";
import { PortalDeposits } from "./portal-deposits";

const NOW = new Date("2026-12-10T12:00:00.000Z");
const SESSION_URL = "https://checkout.stripe.com/c/pay/cs_test_open";

const request = (overrides: Partial<DepositRequest>): DepositRequest => ({
  id: "deposit-1", tenantId: "tenant-default", projectId: "project-1", gateId: "gate-1",
  sessionId: "cs_test_open", url: SESSION_URL, amount: 500, currency: "usd", status: "open",
  createdAt: "2026-12-10T10:00:00.000Z", ...overrides,
});

const render = (requests: DepositRequest[]) =>
  renderToStaticMarkup(createElement(PortalDeposits, { requests, now: NOW }));

describe("Deposit in the Client portal", () => {
  it("offers the Checkout link of an open Deposit", () => {
    const html = render([request({})]);

    expect(html).toContain("$500.00");
    expect(html).toContain(`href="${SESSION_URL}"`);
    expect(html).toContain("Pay $500.00 with Stripe");
  });

  it("shows a paid Deposit as received, without a link", () => {
    const html = render([request({ status: "paid" })]);

    expect(html).toContain("Deposit received.");
    expect(html).not.toContain("href=");
  });

  it("does not offer an expired link", () => {
    const html = render([request({ createdAt: "2026-12-09T11:00:00.000Z" })]);

    expect(html).toContain("Its payment link has expired");
    expect(html).not.toContain("href=");
  });

  it("shows a delayed payment as processing, even after its link's deadline, without a link", () => {
    for (const createdAt of ["2026-12-10T10:00:00.000Z", "2026-12-08T10:00:00.000Z"]) {
      const html = render([request({ status: "processing", createdAt })]);

      expect(html).toContain("$500.00</span> Deposit: payment processing.");
      expect(html).not.toMatch(/expired|new one|href=/);
    }
  });

  it("says when a delayed payment did not go through, without a link", () => {
    const html = render([request({ status: "failed" })]);

    expect(html).toContain("$500.00</span> Deposit: the payment did not go through.");
    expect(html).not.toContain("href=");
  });

  it("names the time zone of the payment deadline", () => {
    expect(render([request({ expiresAt: "2026-12-11T09:30:00.000Z" })]))
      .toMatch(/The payment link works until Dec 11, 2026, 9:30\sAM UTC\./);
  });

  it("shows nothing when no Deposit was requested", () => {
    expect(render([])).toBe("");
  });
});
