import { auth } from "@/auth";
import { getAgentMemory } from "@/lib/agents/agent-memory";
import { agentMemoryAccessError, handleAgentHistory } from "@/lib/agents/agent-memory-api";
import { toAuthSession } from "@/lib/auth/to-auth-session";
import { agentNameFromSegment } from "@/lib/agents/spawned-teammates";

type RouteContext = {
  params: Promise<{ name: string }>;
};

/** The signed-in operator's stored conversation with one agent, for the chat panel. */
export const GET = async (_request: Request, context: RouteContext) => {
  const name = agentNameFromSegment((await context.params).name);
  const session = toAuthSession(await auth());
  const denied = agentMemoryAccessError(session, name);
  if (denied) return Response.json(denied.body, { status: denied.status });
  const result = await handleAgentHistory({
    session,
    agentName: name,
    loadMemory: async () => (await getAgentMemory())?.observational ?? null,
  });
  return Response.json(result.body, {
    status: result.status,
    headers: { "Cache-Control": "no-store" },
  });
};
