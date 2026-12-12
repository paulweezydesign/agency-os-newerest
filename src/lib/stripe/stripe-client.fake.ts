import {
  StripeClientError,
  type StripeCheckoutSession,
  type StripeClient,
} from "./stripe-client";

/** Test-only. Runtime code must never import this file. */
export type InMemoryStripeClient = StripeClient & {
  sessions: StripeCheckoutSession[];
};

export const createInMemoryStripeClient = (): InMemoryStripeClient => {
  const sessions: StripeCheckoutSession[] = [];
  let seq = 0;

  return {
    sessions,
    createCheckoutSession: async ({
      tenantId,
      projectId,
      amount,
      currency = "usd",
      gateId,
    }) => {
      if (amount <= 0) {
        throw new StripeClientError("amount must be positive");
      }

      seq += 1;
      const session: StripeCheckoutSession = {
        id: `cs_test_${seq}`,
        url: `https://checkout.stripe.test/pay/cs_test_${seq}`,
        amount,
        currency,
        projectId,
        tenantId,
        status: "open",
        // Stripe's default lifetime: https://docs.stripe.com/api/checkout/sessions/create
        expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
      };
      sessions.push(session);
      // gateId reserved for metadata parity with real Stripe
      void gateId;
      return session;
    },
    expireCheckoutSession: async ({ sessionId }) => {
      const session = sessions.find((entry) => entry.id === sessionId);
      if (!session) {
        throw new StripeClientError("No such Checkout Session", { status: 404 });
      }
      return session.status === "complete" ? "complete" : "expired";
    },
  };
};
