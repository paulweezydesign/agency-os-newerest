import { NextResponse } from "next/server";

/**
 * The answer of a webhook route whose provider verification is not built yet.
 * Development mode, fixture signatures and request headers are not
 * authorization, so the route fails closed in every runtime.
 */
export const rejectUnconfiguredWebhook = () =>
  NextResponse.json({ error: "Live webhooks are not configured" }, { status: 503 });
