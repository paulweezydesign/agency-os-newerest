import { resolveOperatorApiAccess } from "@/lib/auth/operator-api-access";
import type { AuthSession } from "@/lib/auth/session-context";
import { apply, changeInput, createInput, idSchema, leadView, newLead } from "./pilot";
import { pilotEnabled, type PilotEnv } from "./config";
import type { PilotStore } from "./store";

const reply = (status: number, body: unknown) =>
  Response.json(body, { status, headers: { "Cache-Control": "private, no-store" } });
const error = (status: number, message: string) => reply(status, { error: message });

const readBody = async (request: Request): Promise<unknown> => {
  const reader = request.body?.getReader();
  if (!reader) return undefined;
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let size = 0;
  let json = "";
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return JSON.parse(json + decoder.decode());
      size += value.byteLength;
      if (size > 24_576) {
        await reader.cancel();
        return undefined;
      }
      json += decoder.decode(value, { stream: true });
    }
  } catch {
    return undefined;
  } finally {
    reader.releaseLock();
  }
};

export const handlePilot = async ({
  session, request, id, load, env = process.env, now = () => new Date().toISOString(),
}: {
  session: AuthSession; request: Request; id?: string; load: () => Promise<PilotStore>;
  env?: PilotEnv; now?: () => string;
}): Promise<Response> => {
  if (!pilotEnabled(env)) return error(404, "Pilot unavailable.");
  const access = resolveOperatorApiAccess(session);
  if (access.status === "unauthenticated") return error(401, "Sign in to continue.");
  if (access.status === "forbidden") return error(403, "Operator access required.");
  const actor = access.context;
  if (id !== undefined && !idSchema.safeParse(id).success) return error(404, "Lead not found.");
  const { method } = request;
  try {
    if (method === "GET") {
      const store = await load();
      if (id === undefined) return reply(200, await store.list(actor.tenantId));
      const lead = await store.get(actor.tenantId, id);
      return lead ? reply(200, leadView(lead)) : error(404, "Lead not found.");
    }
    if (!((method === "POST" && id === undefined) || (method === "PATCH" && id !== undefined))) {
      return error(405, "Method unavailable.");
    }
    // Cross-origin forms cannot send JSON, and this API does not grant CORS.
    if (request.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== "application/json") {
      return error(415, "Use application/json.");
    }
    const body = await readBody(request);
    if (id === undefined) {
      const parsed = createInput.safeParse(body);
      if (!parsed.success) return error(400, "Enter a lead name and an optional valid email.");
      const lead = newLead(parsed.data, actor, now());
      if (env.AGENCYOS_OPERATOR_PILOT_REAL_LEADS !== "true" && lead.email && !lead.email.toLowerCase().endsWith(".test")) {
        return error(400, "Use a fictional .test address in rehearsal mode.");
      }
      const store = await load();
      if (await store.insert(lead)) return reply(201, leadView(lead));
      const existing = await store.get(actor.tenantId, lead.id);
      return existing && existing.created.actor === actor.userId && existing.name === lead.name && existing.email === lead.email
        ? reply(200, leadView(existing)) : error(409, "Lead ID is already in use.");
    }
    const parsed = changeInput.safeParse(body);
    if (!parsed.success) return error(400, "Check the score, reason or draft fields and try again.");
    const store = await load();
    for (let attempt = 0; attempt < 2; attempt++) {
      const lead = await store.get(actor.tenantId, id);
      if (!lead) return error(404, "Lead not found.");
      const result = apply(lead, parsed.data, actor, now());
      if (result.kind === "conflict") return error(409, result.message);
      if (result.kind === "replay" || await store.replace(result.lead, lead.version)) {
        return reply(200, leadView(result.lead));
      }
      // Re-read once: identical retries can find the recorded decision, but a stale
      // or competing command cannot be replayed against a new version.
    }
    return error(409, "The lead changed. Reload before trying again.");
  } catch {
    return error(503, "Pilot storage is unavailable. Check the lead before repeating the action.");
  }
};
