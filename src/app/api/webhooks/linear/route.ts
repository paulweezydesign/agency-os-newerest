import { NextResponse } from "next/server";
import { readIntegration } from "@/lib/integrations/registry";
import { getLinearRuntime } from "@/lib/linear/get-linear-runtime";
import {
  handleLinearWebhook,
  LINEAR_WEBHOOK_MAX_BYTES,
} from "@/lib/linear/linear-webhook-api";
import { LINEAR_SIGNATURE_HEADER } from "@/lib/linear/linear-webhook-signature";
import { readRequestBody } from "@/lib/webhooks/read-request-body";

export const POST = async (request: Request) => {
  const webhook = readIntegration("linearWebhook");
  if (!webhook.configured) {
    return NextResponse.json(
      { error: "The Linear webhook is not configured" },
      { status: 503 },
    );
  }

  // The signature covers these exact bytes, so they are read before any parsing.
  const rawBody = await readRequestBody(request, LINEAR_WEBHOOK_MAX_BYTES);
  if (rawBody === null) {
    return NextResponse.json({ error: "Webhook payload too large" }, { status: 413 });
  }
  const result = await handleLinearWebhook({
    rawBody,
    signature: request.headers.get(LINEAR_SIGNATURE_HEADER),
    secret: webhook.values.LINEAR_WEBHOOK_SECRET,
    getRuntime: getLinearRuntime,
  });
  return NextResponse.json(result.body, { status: result.status });
};
