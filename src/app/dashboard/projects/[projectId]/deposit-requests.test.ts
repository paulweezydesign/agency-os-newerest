import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { createInMemoryDepositRequestRepository } from "@/lib/stripe/deposit-request-repository";
import type { DepositRequest } from "@/lib/stripe/deposit-request-schemas";
import { describeDepositRequest } from "./deposit-display";
import { DepositRequests } from "./deposit-requests";

const SESSION_URL = "https://checkout.stripe.com/c/pay/cs_test_open";
const DAY_MS = 24 * 60 * 60 * 1000;

const storeRequests = async () => {
  const repository = createInMemoryDepositRequestRepository();
  const base = { tenantId: "tenant-default", projectId: "project-1", currency: "usd" as const };
  await repository.create({ ...base, gateId: "gate-paid", sessionId: "cs_test_paid",
    url: "https://checkout.stripe.com/c/pay/cs_test_paid", amount: 1250.5 });
  await repository.markPaid("cs_test_paid");
  await repository.create({ ...base, gateId: "gate-open", sessionId: "cs_test_open",
    url: SESSION_URL, amount: 500 });
  return repository.listByProject("tenant-default", "project-1");
};

const render = (requests: DepositRequest[], now: Date, webhookMissing: string[] = []) =>
  renderToStaticMarkup(createElement(DepositRequests, { requests, depositTotal: 1250.5, now, webhookMissing }));

const itemOf = (html: string, text: string) => {
  const at = html.indexOf(text);
  expect(at).toBeGreaterThan(-1);
  return html.slice(html.lastIndexOf("<li", at), html.indexOf("</li>", at));
};

describe("Deposits on the Project page", () => {
  it("shows an open request with its Checkout link and amount, and a paid one as paid", async () => {
    const requests = await storeRequests();

    const html = render(requests, new Date());

    expect(html).toContain("Credited to this Project: $1,250.50");
    const open = itemOf(html, "$500.00");
    expect(open).toContain("Open, no payment recorded yet");
    expect(open).toContain(`href="${SESSION_URL}"`);
    expect(open).toContain("link expires");
    expect(open).toContain('href="/dashboard/policy-gates?gateId=gate-open#gate-gate-open"');
    const paid = itemOf(html, "$1,250.50 · ");
    expect(paid).toContain("Paid, confirmed by Stripe");
    expect(paid).not.toContain("checkout.stripe.com");
    expect(html).not.toContain("not connected");
  });

  it("stops offering a Checkout link once it has expired", async () => {
    const requests = await storeRequests();
    const open = requests.find((request) => request.status === "open")!;

    const html = render(requests, new Date(Date.parse(open.createdAt) + DAY_MS));

    const expired = itemOf(html, "$500.00");
    expect(expired).toContain("No payment recorded, Checkout link expired");
    expect(expired).toContain("Check Stripe before requesting a new Deposit");
    expect(expired).not.toContain(SESSION_URL);
    expect(describeDepositRequest(open, new Date(Date.parse(open.createdAt) + DAY_MS - 1)).state)
      .toBe("awaiting_payment");
  });

  it("takes the link's deadline from Stripe, and names its time zone", () => {
    const request: DepositRequest = {
      id: "deposit-1", tenantId: "tenant-default", projectId: "project-1", gateId: "gate-1",
      sessionId: "cs_test_1", url: SESSION_URL, amount: 10, currency: "usd", status: "open",
      createdAt: "2026-12-10T10:00:00.000Z", expiresAt: "2026-12-10T10:30:00.000Z",
    };

    expect(describeDepositRequest(request, new Date("2026-12-10T10:29:59.999Z")))
      .toMatchObject({ state: "awaiting_payment", linkExpiresAt: new Date(request.expiresAt!) });
    expect(describeDepositRequest(request, new Date("2026-12-10T10:30:00.000Z")).state)
      .toBe("link_expired");
    expect(render([request], new Date("2026-12-10T10:15:00.000Z")))
      .toMatch(/Requested Dec 10, 2026, 10:00\sAM UTC · link expires Dec 10, 2026, 10:30\sAM UTC/);
  });

  it("gives a request stored without Stripe's deadline the default 24 hours", () => {
    const request: DepositRequest = {
      id: "deposit-1", tenantId: "tenant-default", projectId: "project-1", gateId: "gate-1",
      sessionId: "cs_test_1", url: SESSION_URL, amount: 10, currency: "usd", status: "open",
      createdAt: "2026-12-10T10:00:00.000Z",
    };

    expect(describeDepositRequest(request, new Date("2026-12-11T09:59:59.999Z")))
      .toMatchObject({ state: "awaiting_payment", linkExpiresAt: new Date("2026-12-11T10:00:00.000Z") });
    expect(describeDepositRequest(request, new Date("2026-12-11T10:00:00.000Z")).state)
      .toBe("link_expired");
  });

  it("links a Checkout URL only when it is https", () => {
    const request: DepositRequest = {
      id: "deposit-1", tenantId: "tenant-default", projectId: "project-1", gateId: "gate-1",
      sessionId: "cs_test_1", url: "javascript:alert(1)", amount: 10, currency: "usd",
      status: "open", createdAt: new Date().toISOString(),
    };

    expect(describeDepositRequest(request, new Date()).checkoutUrl).toBeUndefined();
    expect(render([request], new Date())).not.toContain("javascript:");
  });

  it("shows a delayed payment as processing and a failed one as failed, never as expired", async () => {
    const repository = createInMemoryDepositRequestRepository();
    const base = { tenantId: "tenant-default", projectId: "project-1", currency: "usd" as const };
    await repository.create({ ...base, gateId: "gate-processing", sessionId: "cs_test_processing",
      url: "https://checkout.stripe.com/c/pay/cs_test_processing", amount: 300 });
    await repository.markProcessing("cs_test_processing");
    await repository.create({ ...base, gateId: "gate-failed", sessionId: "cs_test_failed",
      url: "https://checkout.stripe.com/c/pay/cs_test_failed", amount: 400 });
    await repository.markProcessing("cs_test_failed");
    await repository.markFailed("cs_test_failed");
    const requests = await repository.listByProject("tenant-default", "project-1");

    const html = render(requests, new Date(Date.now() + 3 * DAY_MS));

    const processing = itemOf(html, "$300.00");
    expect(processing).toContain("Payment processing");
    expect(processing).toContain("It is credited here once Stripe confirms it");
    expect(processing).not.toMatch(/expired|checkout\.stripe\.com/);
    const failed = itemOf(html, "$400.00");
    expect(failed).toContain("Payment did not go through");
    expect(failed).toContain("Nothing was credited");
    expect(failed).not.toMatch(/expired|checkout\.stripe\.com/);
  });

  it("says when payments cannot be recorded because the Stripe webhook is not connected", async () => {
    const html = render([], new Date(), ["STRIPE_WEBHOOK_SECRET"]);

    expect(html).toContain("The Stripe payment webhook is not connected");
    expect(html).toContain("STRIPE_WEBHOOK_SECRET");
    expect(html).toContain("No Deposit requested yet.");
  });
});
