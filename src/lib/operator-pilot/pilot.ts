import { createHash } from "node:crypto";
import { z } from "zod";

type Actor = { userId: string; tenantId: string };
export const idSchema = z.uuid();
const emailSchema = z.email().max(254);
const line = (max: number) => z.string().trim().min(1).max(max);
const scoreSchema = z.number().int().min(0).max(100);
export const createInput = z.strictObject({
  id: idSchema,
  name: line(160),
  email: emailSchema.optional(),
});
type Create = z.infer<typeof createInput>;

const meta = { version: z.number().int().min(0).max(50), requestId: idSchema };
export const changeInput = z.discriminatedUnion("kind", [
  z.strictObject({ ...meta, kind: z.literal("assess"), score: scoreSchema, reason: line(500) }),
  z.strictObject({ ...meta, kind: z.literal("draft"), subject: line(160), body: line(4000), suggestionId: idSchema.optional() }),
  z.strictObject({ ...meta, kind: z.literal("decide"), draftId: idSchema, outcome: z.enum(["approved", "declined"]) }),
  // The browser only asks. The server owns the model, the prompt and what it sends.
  z.strictObject({ ...meta, kind: z.literal("suggest") }),
]);
export type Change = z.infer<typeof changeInput>;
/** What the model may return for a suggestion: the same limits as an operator's draft. */
export const suggestionContent = z.strictObject({ subject: line(160), body: line(4000) });

export type Route = "disqualified" | "nurture" | "onboard";
type Stamp = { actor: string; at: string };
type Assessment = Stamp & { score: number; reason: string; route: Route };
type Draft = Stamp & { id: string; subject: string; body: string; basedOn?: string };
type Decision = Stamp & { draftId: string; outcome: "approved" | "declined" };
/** `actor` is the operator who asked and `id` is that request's ID. */
type SuggestionRequest = Stamp & { id: string; modelId: string; promptVersion: string };
export type SuggestionOutcome = { outcome: "ready"; subject: string; body: string } | { outcome: "failed" };
export type Suggestion = SuggestionRequest & (
  | { state: "requested" }
  | { state: "ready"; subject: string; body: string; finishedAt: string }
  | { state: "failed"; finishedAt: string }
);
export type Event =
  | { kind: "assess"; assessment: Assessment }
  | { kind: "draft"; draft: Draft }
  | { kind: "decide"; decision: Decision }
  | { kind: "suggest"; suggestion: SuggestionRequest }
  | ({ kind: "suggested"; suggestionId: string; at: string } & SuggestionOutcome);

type Audit = { requestId: string; fingerprint: string; event: Event };
export type Lead = {
  id: string;
  tenantId: string;
  name: string;
  email: string | null;
  created: Stamp;
  updatedAt: string;
  version: number;
  assessment: Assessment | null;
  draft: Draft | null;
  decision: Decision | null;
  /** The latest AI suggestion not yet replaced. Absent on leads saved before suggestions existed. */
  suggestion?: Suggestion | null;
  /** Set when the lead was created in real-leads mode. Such a lead is never sent to a model. */
  real?: true;
  history: Audit[];
};
type Transition =
  | { kind: "write" | "replay"; lead: Lead }
  | { kind: "conflict"; message: string };

export const newLead = (input: Create, actor: Actor, at: string, real = false): Lead => ({
  id: input.id, tenantId: actor.tenantId, name: input.name, email: input.email ?? null,
  created: { actor: actor.userId, at }, updatedAt: at, version: 0,
  assessment: null, draft: null, decision: null, suggestion: null, history: [],
  ...(real ? { real: true as const } : {}),
});

// A model call is cut off after 30 seconds and its request cannot outlive a minute, so a
// request this old with no result will never get one.
const IN_FLIGHT_MS = 60_000;
/**
 * Suggestion requests that may still be waiting on the model. This reads the history, not
 * the current suggestion: an assessment or a draft replaces the current suggestion while
 * the earlier model call is still running.
 */
const inFlight = (lead: Lead, at: string): number => lead.history.filter(({ event }) =>
  event.kind === "suggest"
  && Date.parse(at) - Date.parse(event.suggestion.at) < IN_FLIGHT_MS
  && !lead.history.some(({ event: later }) => later.kind === "suggested" && later.suggestionId === event.suggestion.id),
).length;

const classify = (score: number): Route => score >= 70 ? "onboard" : score >= 40 ? "nurture" : "disqualified";

const digest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");

/** `drafter` names the server-chosen model and prompt. Without it, a suggestion cannot be admitted. */
export const apply = (
  lead: Lead, change: Change, actor: Actor, at: string,
  drafter?: { modelId: string; promptVersion: string },
): Transition => {
  const conflict = (message: string): Transition => ({ kind: "conflict", message });
  if (lead.tenantId !== actor.tenantId) return conflict("Lead unavailable.");
  // Validation gives the payload a fixed order and strips no accepted fields.
  const fingerprint = digest([actor.userId, change]);
  const prior = lead.history.find(({ requestId }) => requestId === change.requestId);
  if (prior) {
    return prior.fingerprint === fingerprint ? { kind: "replay", lead } : conflict("This request ID was already used.");
  }
  if (lead.version !== change.version) return conflict("The lead changed. Review its latest version before trying again.");
  if (lead.history.length >= 50) return conflict("This pilot lead reached its 50-change audit limit.");
  // Each request still waiting on the model keeps one entry free for its result.
  const waiting = inFlight(lead, at);
  if (lead.history.length + waiting >= 50) {
    return conflict("An AI suggestion is still in progress and needs the last audit entry. Try again in a minute.");
  }

  const stamp = { actor: actor.userId, at };
  let event: Event;
  let fields: Partial<Lead>;
  switch (change.kind) {
    case "assess": {
      const assessment = { ...stamp, score: change.score, reason: change.reason, route: classify(change.score) };
      event = { kind: "assess", assessment };
      // A suggestion was written from the earlier reason, and a decision was made under the
      // earlier assessment. Neither carries over: the saved draft goes back to awaiting
      // review. The earlier decision stays in the history.
      fields = { assessment, suggestion: null, decision: null };
      break;
    }
    case "draft": {
      if (!lead.assessment) return conflict("Save an assessment before drafting a follow-up.");
      const { suggestionId } = change;
      if (suggestionId !== undefined && !(lead.suggestion?.id === suggestionId && lead.suggestion.state === "ready")) {
        return conflict("That AI suggestion is no longer current. Review the latest version.");
      }
      const draft = {
        ...stamp, id: change.requestId, subject: change.subject, body: change.body,
        ...(suggestionId === undefined ? {} : { basedOn: suggestionId }),
      };
      event = { kind: "draft", draft };
      fields = { draft, decision: null, suggestion: null };
      break;
    }
    case "suggest": {
      if (!drafter) return conflict("AI draft suggestions are unavailable.");
      if (lead.real) return conflict("AI draft suggestions are for fictional leads only.");
      if (!lead.assessment) return conflict("Save an assessment before asking for a suggestion.");
      // One model call per lead at a time, whatever else has changed on the lead since.
      if (waiting > 0) return conflict("A suggestion is already in progress. Wait a minute before asking again.");
      // The request and its result are two audit entries.
      if (lead.history.length >= 49) return conflict("This pilot lead is too close to its 50-change audit limit for a suggestion.");
      const suggestion = { ...stamp, id: change.requestId, modelId: drafter.modelId, promptVersion: drafter.promptVersion };
      event = { kind: "suggest", suggestion };
      fields = { suggestion: { ...suggestion, state: "requested" } };
      break;
    }
    case "decide": {
      if (lead.draft?.id !== change.draftId) return conflict("That is not the current draft. Review the latest revision.");
      if (lead.decision) return conflict("This draft already has a decision. Save a new revision to review again.");
      const decision = { ...stamp, draftId: change.draftId, outcome: change.outcome };
      event = { kind: "decide", decision };
      fields = { decision };
      break;
    }
  }
  return {
    kind: "write",
    lead: {
      ...lead, ...fields, updatedAt: at, version: lead.version + 1,
      history: [...lead.history, { event, fingerprint, requestId: change.requestId }],
    },
  };
};

/**
 * Records what the model returned for an admitted request. The server calls this;
 * it is never a browser command. `entryId` is a fresh ID for the audit entry.
 */
export const completeSuggestion = (
  lead: Lead, suggestionId: string, result: SuggestionOutcome, at: string, entryId: string,
): Transition => {
  const conflict = (message: string): Transition => ({ kind: "conflict", message });
  if (!lead.history.some(({ event }) => event.kind === "suggest" && event.suggestion.id === suggestionId)) {
    return conflict("Suggestion unavailable.");
  }
  if (lead.history.some(({ event }) => event.kind === "suggested" && event.suggestionId === suggestionId)) {
    return { kind: "replay", lead };
  }
  if (lead.history.length >= 50) return conflict("This pilot lead reached its 50-change audit limit.");
  const outcome: SuggestionOutcome = result.outcome === "ready"
    ? { outcome: "ready", subject: result.subject, body: result.body } : { outcome: "failed" };
  // A newer request, assessment or draft may have replaced this suggestion while the
  // model was working. The result is still recorded in the history.
  const pending = lead.suggestion?.id === suggestionId && lead.suggestion.state === "requested" ? lead.suggestion : null;
  let fields: Partial<Lead> = {};
  if (pending) {
    const { state: _, ...request } = pending;
    fields = {
      suggestion: outcome.outcome === "ready"
        ? { ...request, state: "ready", subject: outcome.subject, body: outcome.body, finishedAt: at }
        : { ...request, state: "failed", finishedAt: at },
    };
  }
  return {
    kind: "write",
    lead: {
      ...lead, ...fields, updatedAt: at, version: lead.version + 1,
      history: [...lead.history, {
        event: { kind: "suggested", suggestionId, at, ...outcome },
        fingerprint: digest(["system", suggestionId, outcome.outcome]), requestId: entryId,
      }],
    },
  };
};

export const leadView = ({ tenantId: _, history, ...lead }: Lead) => ({
  ...lead,
  suggestion: lead.suggestion ?? null,
  history: history.map(({ event }) => event),
});
export type LeadView = ReturnType<typeof leadView>;
export type LeadSummary = Pick<Lead, "id" | "name" | "assessment" | "updatedAt">;
