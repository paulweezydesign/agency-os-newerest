import { resolveOperatorApiAccess } from "@/lib/auth/operator-api-access";
import type { AuthSession } from "@/lib/auth/session-context";
import {
  apply, changeInput, completeSuggestion, createInput, idSchema, leadView, newLead, suggestionContent,
  type Lead, type SuggestionOutcome,
} from "./pilot";
import { pilotDraftAssistEnabled, pilotEnabled, type PilotEnv } from "./config";
import { PROMPT_VERSION, withDeadline, type DraftSuggester } from "./draft-suggester";
import { PilotFault, reportPilotFailure, type PilotReporter } from "./report";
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

// The admitted request is the only one that may call the model. Whatever happens next
// is recorded as that request's result, and nothing is retried automatically.
const runSuggestion = async (
  store: PilotStore, admitted: Lead, drafter: DraftSuggester, now: () => string, newId: () => string,
  report: PilotReporter,
): Promise<Lead> => {
  const request = admitted.suggestion;
  if (!request || !admitted.assessment) return admitted;
  const { score, route, reason } = admitted.assessment;
  let outcome: SuggestionOutcome = { outcome: "failed" };
  try {
    // The contact email is deliberately not sent.
    const content = suggestionContent.safeParse(
      await withDeadline((signal) => drafter.suggest({ name: admitted.name, score, route, reason }, signal)),
    );
    if (content.success) outcome = { outcome: "ready", subject: content.data.subject, body: content.data.body };
    else report("AI draft request", new PilotFault("The model's output did not fit the subject and message limits"));
  } catch (cause) {
    // Provider errors can carry request data. The recorded outcome is the audit trail,
    // and the server log gets the error's class and status only.
    report("AI draft request", cause);
  }
  let lead = admitted;
  for (let attempt = 0; attempt < 3; attempt++) {
    if (attempt > 0) {
      const fresh = await store.get(admitted.tenantId, admitted.id);
      if (!fresh) break;
      lead = fresh;
    }
    const result = completeSuggestion(lead, request.id, outcome, now(), newId());
    if (result.kind === "conflict") break;
    if (result.kind === "replay" || await store.replace(result.lead, lead.version)) return result.lead;
  }
  // The result could not be recorded. The lead keeps showing the request as unfinished.
  report("AI draft result", new PilotFault("The result could not be recorded on the lead"));
  return (await store.get(admitted.tenantId, admitted.id)) ?? lead;
};

export const handlePilot = async ({
  session, request, id, load, suggester, env = process.env,
  now = () => new Date().toISOString(), newId = () => crypto.randomUUID(), report = reportPilotFailure,
}: {
  session: AuthSession; request: Request; id?: string; load: () => Promise<PilotStore>;
  suggester?: () => Promise<DraftSuggester>;
  env?: PilotEnv; now?: () => string; newId?: () => string; report?: PilotReporter;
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
      const realLeads = env.AGENCYOS_OPERATOR_PILOT_REAL_LEADS === "true";
      // Recorded on the lead itself, so switching modes later cannot make it look fictional.
      const lead = newLead(parsed.data, actor, now(), realLeads);
      if (!realLeads && lead.email && !lead.email.toLowerCase().endsWith(".test")) {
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
    const change = parsed.data;
    let drafter: DraftSuggester | undefined;
    if (change.kind === "suggest") {
      if (!suggester || !pilotDraftAssistEnabled(env)) return error(404, "AI draft suggestions are off.");
      try {
        drafter = await suggester();
      } catch (cause) {
        report("AI draft setup", cause);
        return error(503, "AI draft suggestions are not configured on this server.");
      }
    }
    const store = await load();
    for (let attempt = 0; attempt < 2; attempt++) {
      const lead = await store.get(actor.tenantId, id);
      if (!lead) return error(404, "Lead not found.");
      const result = apply(lead, change, actor, now(), drafter && {
        modelId: drafter.modelId, promptVersion: PROMPT_VERSION,
      });
      if (result.kind === "conflict") return error(409, result.message);
      // A replayed suggestion request returns the recorded state. It never calls the model again.
      if (result.kind === "replay") return reply(200, leadView(result.lead));
      if (await store.replace(result.lead, lead.version)) {
        return reply(200, leadView(drafter ? await runSuggestion(store, result.lead, drafter, now, newId, report) : result.lead));
      }
      // Re-read once: identical retries can find the recorded decision, but a stale
      // or competing command cannot be replayed against a new version.
    }
    return error(409, "The lead changed. Reload before trying again.");
  } catch (cause) {
    // The operator sees one generic message. The server log says what failed.
    report(`${method} ${id === undefined ? "leads" : "lead"}`, cause);
    return error(503, "Pilot storage is unavailable. Check the lead before repeating the action.");
  }
};
