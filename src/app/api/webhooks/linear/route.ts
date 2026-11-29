import { rejectUnconfiguredWebhook } from "@/lib/webhooks/runtime-policy";

// The synthetic handler is exercised without opening an HTTP listener.
export const POST = (_request: Request) => rejectUnconfiguredWebhook();
