import { NextResponse } from "next/server";
import { readIntegration } from "@/lib/integrations/registry";
import {
  handleStripeWebhook,
  STRIPE_SIGNATURE_HEADER,
  STRIPE_WEBHOOK_MAX_BYTES,
} from "@/lib/stripe/webhook-api";
import { readRequestBody } from "@/lib/webhooks/read-request-body";
import { getStripeWebhookRuntime } from "./get-stripe-webhook-runtime";

export const POST = async (request: Request) => {
  const webhook = readIntegration("stripeWebhook");
  if (!webhook.configured) {
    return NextResponse.json(
      { error: "The Stripe webhook is not configured" },
      { status: 503 },
    );
  }

  // The signature covers these exact bytes, so they are read before any parsing.
  const rawBody = await readRequestBody(request, STRIPE_WEBHOOK_MAX_BYTES);
  if (rawBody === null) {
    return NextResponse.json({ error: "Webhook payload too large" }, { status: 413 });
  }
  const result = await handleStripeWebhook({
    rawBody,
    signature: request.headers.get(STRIPE_SIGNATURE_HEADER),
    secret: webhook.values.STRIPE_WEBHOOK_SECRET,
    getRuntime: getStripeWebhookRuntime,
  });
  return NextResponse.json(result.body, { status: result.status });
};
