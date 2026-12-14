import { NextResponse } from "next/server";
import { getDatabaseHealth } from "@/lib/health/get-database-health";
import { handleHealthRequest } from "@/lib/health/health-api";

// Run on every request, never prerendered or cached by Next.js:
// https://nextjs.org/docs/15/app/api-reference/file-conventions/route-segment-config#dynamic
export const dynamic = "force-dynamic";

/**
 * Public on purpose: an uptime monitor has no session. The answer is a status
 * word only. With GET alone exported, Next.js answers OPTIONS itself and 405
 * to the other methods, and the installed version serves HEAD from GET
 * (next/dist/server/route-modules/app-route/helpers/auto-implement-methods.js):
 * https://nextjs.org/docs/15/app/getting-started/route-handlers-and-middleware#supported-http-methods
 * https://nextjs.org/docs/15/app/api-reference/file-conventions/route#http-methods
 */
export const GET = async () => {
  const result = await handleHealthRequest(getDatabaseHealth());
  return NextResponse.json(result.body, {
    status: result.status,
    headers: { "Cache-Control": "no-store" },
  });
};
