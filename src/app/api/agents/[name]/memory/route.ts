import { auth } from "@/auth";
import { getAgentMemory } from "@/lib/agents/agent-memory";
import {
  agentMemoryAccessError,
  handleAgentMemoryView,
  handleClientNotesEdit,
} from "@/lib/agents/agent-memory-api";
import { toAuthSession } from "@/lib/auth/to-auth-session";
import { agentNameFromSegment } from "@/lib/agents/spawned-teammates";

type RouteContext = {
  params: Promise<{ name: string }>;
};

/** What one agent remembers about the signed-in operator, for the "What I know" drawer. */
export const GET = async (_request: Request, context: RouteContext) => {
  const name = agentNameFromSegment((await context.params).name);
  const session = toAuthSession(await auth());
  const denied = agentMemoryAccessError(session, name);
  if (denied) return Response.json(denied.body, { status: denied.status });
  const result = await handleAgentMemoryView({
    session,
    agentName: name,
    loadMemory: async () => (await getAgentMemory())?.observational ?? null,
  });
  return Response.json(result.body, {
    status: result.status,
    headers: { "Cache-Control": "no-store" },
  });
};

/** The operator changes or deletes one of their own shared Client notes, from the drawer. */
export const PATCH = async (request: Request, context: RouteContext) => {
  const name = agentNameFromSegment((await context.params).name);
  const session = toAuthSession(await auth());
  const denied = agentMemoryAccessError(session, name);
  if (denied) return Response.json(denied.body, { status: denied.status });
  const body: unknown = await request.json().catch(() => ({}));
  const result = await handleClientNotesEdit({
    session,
    agentName: name,
    body,
    loadMemory: async () => (await getAgentMemory())?.observational ?? null,
  });
  return Response.json(result.body, {
    status: result.status,
    headers: { "Cache-Control": "no-store" },
  });
};
