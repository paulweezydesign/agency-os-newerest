import { auth } from "@/auth";
import { toAuthSession } from "@/lib/auth/to-auth-session";
import { handlePilot } from "@/lib/operator-pilot/api";
import { getPilotStore } from "@/lib/operator-pilot/store";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
const handle = async (request: Request) =>
  handlePilot({ session: toAuthSession(await auth()), request, load: getPilotStore });

export const GET = handle;
export const POST = handle;
