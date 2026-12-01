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
  z.strictObject({ ...meta, kind: z.literal("draft"), subject: line(160), body: line(4000) }),
  z.strictObject({ ...meta, kind: z.literal("decide"), draftId: idSchema, outcome: z.enum(["approved", "declined"]) }),
]);
export type Change = z.infer<typeof changeInput>;

type Route = "disqualified" | "nurture" | "onboard";
type Stamp = { actor: string; at: string };
type Assessment = Stamp & { score: number; reason: string; route: Route };
type Draft = Stamp & { id: string; subject: string; body: string };
type Decision = Stamp & { draftId: string; outcome: "approved" | "declined" };
export type Event =
  | { kind: "assess"; assessment: Assessment }
  | { kind: "draft"; draft: Draft }
  | { kind: "decide"; decision: Decision };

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
  history: Audit[];
};
type Transition =
  | { kind: "write" | "replay"; lead: Lead }
  | { kind: "conflict"; message: string };

export const newLead = (input: Create, actor: Actor, at: string): Lead => ({
  id: input.id, tenantId: actor.tenantId, name: input.name, email: input.email ?? null,
  created: { actor: actor.userId, at }, updatedAt: at, version: 0,
  assessment: null, draft: null, decision: null, history: [],
});

const classify = (score: number): Route => score >= 70 ? "onboard" : score >= 40 ? "nurture" : "disqualified";

export const apply = (lead: Lead, change: Change, actor: Actor, at: string): Transition => {
  const conflict = (message: string): Transition => ({ kind: "conflict", message });
  if (lead.tenantId !== actor.tenantId) return conflict("Lead unavailable.");
  // Validation gives the payload a fixed order and strips no accepted fields.
  const fingerprint = createHash("sha256").update(JSON.stringify([actor.userId, change])).digest("hex");
  const prior = lead.history.find(({ requestId }) => requestId === change.requestId);
  if (prior) {
    return prior.fingerprint === fingerprint ? { kind: "replay", lead } : conflict("This request ID was already used.");
  }
  if (lead.version !== change.version) return conflict("The lead changed. Review its latest version before trying again.");
  if (lead.history.length >= 50) return conflict("This pilot lead reached its 50-change audit limit.");

  const stamp = { actor: actor.userId, at };
  let event: Event;
  let fields: Partial<Lead>;
  switch (change.kind) {
    case "assess": {
      const assessment = { ...stamp, score: change.score, reason: change.reason, route: classify(change.score) };
      event = { kind: "assess", assessment };
      fields = { assessment };
      break;
    }
    case "draft": {
      if (!lead.assessment) return conflict("Save an assessment before drafting a follow-up.");
      const draft = { ...stamp, id: change.requestId, subject: change.subject, body: change.body };
      event = { kind: "draft", draft };
      fields = { draft, decision: null };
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

export const leadView = ({ tenantId: _, history, ...lead }: Lead) => ({
  ...lead,
  history: history.map(({ event }) => event),
});
export type LeadView = ReturnType<typeof leadView>;
export type LeadSummary = Pick<Lead, "id" | "name" | "assessment" | "updatedAt">;
