import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { DepositRequest } from "@/lib/stripe/deposit-request-schemas";
import { PortalDeposits, readCheckoutReturn, type CheckoutReturn } from "./portal-deposits";

const NOW = new Date("2026-12-10T12:00:00.000Z");
const SESSION_URL = "https://checkout.stripe.com/c/pay/cs_test_open";

const request = (overrides: Partial<DepositRequest>): DepositRequest => ({
  id: "deposit-1", tenantId: "tenant-default", projectId: "project-1", gateId: "gate-1",
  sessionId: "cs_test_open", url: SESSION_URL, amount: 500, currency: "usd", status: "open",
  createdAt: "2026-12-10T10:00:00.000Z", ...overrides,
});

const render = (requests: DepositRequest[], returned?: CheckoutReturn) =>
  renderToStaticMarkup(createElement(PortalDeposits, { requests, now: NOW, returned }));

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

  it("does not call a return from Checkout a payment", () => {
    const html = render([request({})], readCheckoutReturn("paid", "cs_test_open"));

    expect(html).toContain("Stripe is confirming your payment");
    expect(html).not.toContain("Deposit received");
    // Stripe sent the Client back from paying this session, so its link is not offered again.
    expect(html).not.toContain("href=");
    expect(html).toContain("$500.00</span> Deposit requested. No payment has been recorded yet.");
    expect(render([request({})], readCheckoutReturn("cancelled"))).toContain("You left Stripe Checkout before paying.");
  });

  it("keeps offering the links of the Deposits the Client did not just pay", () => {
    const other = request({ id: "deposit-2", gateId: "gate-2", sessionId: "cs_test_other",
      url: "https://checkout.stripe.com/c/pay/cs_test_other", amount: 250 });

    const html = render([request({}), other], readCheckoutReturn("paid", "cs_test_other"));

    expect(html).toContain(`href="${SESSION_URL}"`);
    expect(html).not.toContain('href="https://checkout.stripe.com/c/pay/cs_test_other"');
    expect(html).toContain("$250.00</span> Deposit requested. No payment has been recorded yet.");
  });

  it("hides no link for a paid return that names no Checkout Session", () => {
    expect(readCheckoutReturn("paid")).toEqual({ outcome: "paid" });
    expect(readCheckoutReturn("paid", ["cs_test_open", "cs_test_open"])).toEqual({ outcome: "paid" });
    expect(render([request({})], readCheckoutReturn("paid"))).toContain(`href="${SESSION_URL}"`);
  });

  it("names the time zone of the payment deadline", () => {
    expect(render([request({ expiresAt: "2026-12-11T09:30:00.000Z" })]))
      .toMatch(/The payment link works until Dec 11, 2026, 9:30\sAM UTC\./);
  });

  it("shows nothing when no Deposit was requested", () => {
    expect(render([])).toBe("");
    expect(readCheckoutReturn(["paid", "paid"])).toBeUndefined();
    expect(readCheckoutReturn("credited")).toBeUndefined();
  });
});
