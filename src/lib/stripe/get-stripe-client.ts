import {
  notConfiguredError,
  readIntegration,
} from "@/lib/integrations/registry";
import type { StripeClient } from "./stripe-client";
import { createStripeHttpClient } from "./stripe-http-client";

/**
 * Checkout Sessions are created and expired through the Stripe adapter once
 * STRIPE_SECRET_KEY and AGENCYOS_APP_URL are set. Until then every call fails
 * with IntegrationNotConfiguredError and nothing leaves AgencyOS. Webhook
 * events are verified by the route with STRIPE_WEBHOOK_SECRET, not by this client.
 */
export const getStripeClient = (): StripeClient => {
  const stripe = readIntegration("stripe");
  if (stripe.configured) return createStripeHttpClient(stripe.values);

  const notConnected = async (): Promise<never> => {
    throw notConfiguredError("stripe");
  };
  return {
    createCheckoutSession: notConnected,
    expireCheckoutSession: notConnected,
  };
};

/** The factory keeps no client between calls, so there is nothing to reset. */
export const resetStripeClientForTests = (): void => {};
