import { auth } from "@/auth";
import { toAuthSession } from "@/lib/auth/to-auth-session";
import { handlePilot } from "@/lib/operator-pilot/api";
import { getPilotStore } from "@/lib/operator-pilot/store";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
const handle = async (request: Request, { params }: { params: Promise<{ id: string }> }) =>
  handlePilot({ session: toAuthSession(await auth()), request, id: (await params).id, load: getPilotStore });

export const GET = handle;
export const PATCH = handle;
