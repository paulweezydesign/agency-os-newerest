import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { unstable_doesMiddlewareMatch } from "next/experimental/testing/server";
import { NextRequest } from "next/server";
import { describe, expect, it } from "vitest";
import { config, middleware } from "@/middleware";
import { CHECKOUT_RETURN_PATHS } from "@/lib/stripe/stripe-http-client";
import CancelledPage from "./cancelled/page";
import PayLayout, { metadata } from "./layout";
import ThankYouPage from "./thank-you/page";

const render = (page: () => React.ReactNode) =>
  renderToStaticMarkup(createElement(PayLayout, null, createElement(page)));

describe("Checkout return pages", () => {
  it("thanks the Client without calling the return a recorded payment", () => {
    const html = render(ThankYouPage);

    expect(html).toContain("Thank you");
    expect(html).toContain("Stripe is confirming your payment.");
    expect(html).toContain("received once Stripe has confirmed it");
    expect(html).not.toMatch(/Deposit received|paid\b/i);
  });

  it("tells a Client who left Checkout that the link still works until it expires", () => {
    const html = render(CancelledPage);

    expect(html).toContain("nothing was charged");
    expect(html).toContain("The payment link from your agency still works until it expires.");
  });

  it("show no Project, payment or session data and link nowhere", () => {
    for (const html of [render(ThankYouPage), render(CancelledPage)]) {
      expect(html).not.toMatch(/href=|\$\d|cs_|project|session/i);
    }
  });

  it("are kept out of search indexes", () => {
    expect(metadata.robots).toEqual({ index: false, follow: false });
  });

  // The middleware runs for these pages too, to set their Content-Security-Policy, and lets a signed-out visit through.
  it("are where Checkout sends the Client, and open without signing in", async () => {
    expect(CHECKOUT_RETURN_PATHS).toEqual({ success: "/pay/thank-you", cancel: "/pay/cancelled" });
    for (const url of Object.values(CHECKOUT_RETURN_PATHS)) {
      const response = await middleware(new NextRequest(`https://agencyos.example.com${url}`));
      expect(response.headers.get("x-middleware-next")).toBe("1");
    }
    expect(unstable_doesMiddlewareMatch({ config, url: "/portal/projects/project-1" })).toBe(true);
  });
});
