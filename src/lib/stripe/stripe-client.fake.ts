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
      };
      sessions.push(session);
      // gateId reserved for metadata parity with real Stripe
      void gateId;
      return session;
    },
  };
};
