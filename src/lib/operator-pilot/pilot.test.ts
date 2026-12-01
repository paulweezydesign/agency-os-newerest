import { describe, expect, it } from "vitest";
import { apply, createInput, changeInput, newLead, type Lead } from "./pilot";

const id = "00000000-0000-4000-8000-000000000000";
const key = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const operator = { userId: "github:123", tenantId: "studio", role: "admin" } as const;
const at = "2026-11-29T02:00:00.000Z";
const start = () => newLead(createInput.parse({ id, name: "Sonoran Outdoor Co." }), operator, at);
const assess = (lead: Lead, score: number, requestId = key(1)) =>
  apply(lead, changeInput.parse({ kind: "assess", version: 0, requestId, score, reason: "Confirm scope and timeline" }), operator, at);
const draft = (lead: Lead, version: number, n = 2) => apply(lead, changeInput.parse({
  kind: "draft", version, requestId: key(n), subject: "A quick question", body: "When do you want the site to go live?",
}), operator, at);
const decide = (lead: Lead, version: number, n = 3, draftId = key(2), outcome = "approved") =>
  apply(lead, changeInput.parse({ kind: "decide", version, requestId: key(n), draftId, outcome }), operator, at);

describe("manual lead pilot", () => {
  it("starts unscored; does not coerce an empty string to zero or accept a claimed actor/tenant", () => {
    expect(start().assessment).toBeNull();
    expect(changeInput.safeParse({ kind: "assess", version: 0, requestId: key(1), score: "", reason: "No" }).success).toBe(false);
    expect(createInput.safeParse({ id, name: "Sonoran", tenantId: "another" }).success).toBe(false);
  });

  it.each([[0, "disqualified"], [39, "disqualified"], [40, "nurture"], [69, "nurture"], [70, "onboard"], [100, "onboard"]])(
    "records score %s and recommends %s", (score, route) => {
      const result = assess(start(), score);
      expect(result).toMatchObject({ kind: "write", lead: { assessment: { score, route, actor: operator.userId, at } } });
    },
  );

  it("requires an assessment, then records the exact draft, decision, actor and time", () => {
    expect(draft(start(), 0).kind).toBe("conflict");
    const scored = assess(start(), 70);
    if (scored.kind !== "write") throw Error("assessment failed");
    const drafted = draft(scored.lead, 1);
    if (drafted.kind !== "write") throw Error("draft failed");
    expect(decide(drafted.lead, 2, 3, key(9)).kind).toBe("conflict");
    const approved = decide(drafted.lead, 2);
    if (approved.kind !== "write") throw Error("decision failed");
    expect(approved.lead.decision).toEqual({ draftId: key(2), outcome: "approved", actor: operator.userId, at });
    expect(decide(approved.lead, 2)).toMatchObject({ kind: "replay", lead: approved.lead });
    expect(decide(approved.lead, 2, 3, key(2), "declined").kind).toBe("conflict");
    expect(decide(approved.lead, 3, 4).kind).toBe("conflict");
    const revised = draft(approved.lead, 3, 5);
    expect(revised).toMatchObject({ kind: "write", lead: { decision: null, draft: { id: key(5) } } });
    if (revised.kind !== "write") throw Error("revision failed");
    expect(revised.lead.history[2].event).toMatchObject({ kind: "decide", decision: approved.lead.decision });
    expect(revised.lead.history[1].event).toMatchObject({ kind: "draft", draft: drafted.lead.draft });
  });

  it("does not apply a stale revision", () => {
    const result = assess(start(), 70);
    if (result.kind !== "write") throw Error("assessment failed");
    expect(assess(result.lead, 40, key(9)).kind).toBe("conflict");
  });
});
