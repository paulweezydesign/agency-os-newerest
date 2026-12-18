import { auth } from "@/auth";
import { getAgentMemory } from "@/lib/agents/agent-memory";
import { agentMemoryAccessError, handleAgentMemoryView } from "@/lib/agents/agent-memory-api";
import { toAuthSession } from "@/lib/auth/to-auth-session";

type RouteContext = {
  params: Promise<{ name: string }>;
};

/** What one agent remembers about the signed-in operator, for the "What I know" drawer. */
export const GET = async (_request: Request, context: RouteContext) => {
  const { name } = await context.params;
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
