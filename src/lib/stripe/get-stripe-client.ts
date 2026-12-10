import {
  notConfiguredError,
  readIntegration,
} from "@/lib/integrations/registry";
import type { StripeClient } from "./stripe-client";
import { createStripeHttpClient } from "./stripe-http-client";
import { constructStripeWebhookEvent } from "./stripe-signature";

/**
 * Checkout Sessions go through the Stripe adapter once STRIPE_SECRET_KEY and
 * AGENCYOS_APP_URL are set; webhook events are verified once
 * STRIPE_WEBHOOK_SECRET is set. Each half is switched on separately, and until
 * then fails with IntegrationNotConfiguredError and nothing leaves AgencyOS.
 */
export const getStripeClient = (): StripeClient => {
  const stripe = readIntegration("stripe");
  const webhook = readIntegration("stripeWebhook");

  return {
    createCheckoutSession: stripe.configured
      ? createStripeHttpClient(stripe.values).createCheckoutSession
      : async () => {
          throw notConfiguredError("stripe");
        },
    constructWebhookEvent: webhook.configured
      ? (input) =>
          constructStripeWebhookEvent({
            ...input,
            secret: webhook.values.STRIPE_WEBHOOK_SECRET,
          })
      : () => {
          throw notConfiguredError("stripeWebhook");
        },
  };
};

/** The factory keeps no client between calls, so there is nothing to reset. */
export const resetStripeClientForTests = (): void => {};
