import { NextResponse } from "next/server";

/**
 * No provider-authenticated HTTP webhook is installed. Development mode, fixture
 * signatures and request headers are not authorization. Test the synthetic
 * domain handlers directly with injected repositories instead.
 */
export const rejectUnconfiguredWebhook = () =>
  NextResponse.json({ error: "Live webhooks are not configured" }, { status: 503 });
