import {
  notConfiguredError,
  readIntegration,
} from "@/lib/integrations/registry";
import type { StripeClient } from "./stripe-client";
import { createStripeHttpClient } from "./stripe-http-client";

/**
 * Checkout Sessions go through the Stripe adapter once STRIPE_SECRET_KEY and
 * AGENCYOS_APP_URL are set. Until then every call fails with
 * IntegrationNotConfiguredError and nothing leaves AgencyOS. Webhook events
 * are verified by the route with STRIPE_WEBHOOK_SECRET, not by this client.
 */
export const getStripeClient = (): StripeClient => {
  const stripe = readIntegration("stripe");

  return {
    createCheckoutSession: stripe.configured
      ? createStripeHttpClient(stripe.values).createCheckoutSession
      : async () => {
          throw notConfiguredError("stripe");
        },
  };
};

/** The factory keeps no client between calls, so there is nothing to reset. */
export const resetStripeClientForTests = (): void => {};
