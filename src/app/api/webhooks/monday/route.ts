import { NextResponse } from "next/server";
import { readIntegration } from "@/lib/integrations/registry";
import { getLinearRuntime } from "@/lib/linear/get-linear-runtime";
import { getMondayRuntime } from "@/lib/monday-sync/get-monday-runtime";
import { readMondayBoardMapping } from "@/lib/monday-sync/map-task";
import {
  handleMondayWebhook,
  MONDAY_WEBHOOK_MAX_BYTES,
} from "@/lib/monday-sync/monday-webhook-api";
import {
  MONDAY_AUTHORIZATION_HEADER,
  requestEndpoint,
} from "@/lib/monday-sync/monday-webhook-signature";
import { mirrorTask } from "@/lib/tasks/mirror-task";
import { readRequestBody } from "@/lib/webhooks/read-request-body";

export const POST = async (request: Request) => {
  const webhook = readIntegration("mondayWebhook");
  if (!webhook.configured) {
    return NextResponse.json(
      { error: "The Monday.com webhook is not configured" },
      { status: 503 },
    );
  }
  // The board, status column and labels tell which changes the webhook mirrors.
  const monday = readIntegration("monday");
  if (!monday.configured) {
    return NextResponse.json(
      { error: "The Monday.com webhook needs Monday.com to be connected" },
      { status: 503 },
    );
  }

  const rawBody = await readRequestBody(request, MONDAY_WEBHOOK_MAX_BYTES);
  if (rawBody === null) {
    return NextResponse.json({ error: "Webhook payload too large" }, { status: 413 });
  }
  const result = await handleMondayWebhook({
    rawBody,
    authorization: request.headers.get(MONDAY_AUTHORIZATION_HEADER),
    secret: webhook.values.MONDAY_SIGNING_SECRET,
    endpoint: requestEndpoint(request.url, request.headers.get("host")),
    board: readMondayBoardMapping(monday.values),
    getRuntime: getMondayRuntime,
    mirrorElsewhere: (task) =>
      mirrorTask(task, [async (changed) => (await getLinearRuntime()).syncTask(changed)]),
  });
  return NextResponse.json(result.body, { status: result.status });
};
