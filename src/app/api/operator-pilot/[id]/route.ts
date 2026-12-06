import { auth } from "@/auth";
import { toAuthSession } from "@/lib/auth/to-auth-session";
import { handlePilot } from "@/lib/operator-pilot/api";
import { createPilotDraftSuggester } from "@/lib/operator-pilot/draft-suggester";
import { getPilotStore } from "@/lib/operator-pilot/store";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
// An AI draft suggestion waits on one model call with a 30-second deadline.
export const maxDuration = 60;
const handle = async (request: Request, { params }: { params: Promise<{ id: string }> }) =>
  handlePilot({
    session: toAuthSession(await auth()), request, id: (await params).id, load: getPilotStore,
    suggester: () => createPilotDraftSuggester(),
  });

export const GET = handle;
export const PATCH = handle;
