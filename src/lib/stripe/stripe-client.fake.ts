import {
  StripeClientError,
  type StripeCheckoutSession,
  type StripeClient,
  type StripeWebhookEvent,
} from "./stripe-client";

/** Test-only. Runtime code must never import this file. */
export type InMemoryStripeClient = StripeClient & {
  sessions: StripeCheckoutSession[];
  webhookSecret: string;
};

export const createInMemoryStripeClient = (
  webhookSecret = "whsec_test",
): InMemoryStripeClient => {
  const sessions: StripeCheckoutSession[] = [];
  let seq = 0;

  return {
    sessions,
    webhookSecret,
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
    constructWebhookEvent: ({ payload, signature }) => {
      if (signature !== webhookSecret) {
        throw new StripeClientError("Invalid webhook signature");
      }

      const parsed = JSON.parse(payload) as StripeWebhookEvent;
      if (parsed.type !== "checkout.session.completed") {
        throw new StripeClientError(`Unsupported event type: ${parsed.type}`);
      }
      return parsed;
    },
  };
};
