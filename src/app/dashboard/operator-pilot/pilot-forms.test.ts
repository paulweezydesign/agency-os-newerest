import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));
import type { LeadView } from "@/lib/operator-pilot/pilot";
import { LeadForms, NewLeadForm } from "./pilot-forms";

const stamp = { actor: "github:101", at: "2026-11-29T03:00:00.000Z" };
const assessment = { ...stamp, score: 70, reason: "Confirm timeline", route: "onboard" } as const;
const lead: LeadView = {
  id: "00000000-0000-4000-8000-000000000000", name: "Sonoran Outdoor Co.", email: "sonoran@example.test",
  created: stamp, updatedAt: stamp.at, version: 2, assessment,
  draft: { ...stamp, id: "00000000-0000-4000-8000-000000000002", subject: "Design inquiry", body: "When should we launch?" },
  decision: null, suggestion: null, history: [],
};
const request = { ...stamp, id: "00000000-0000-4000-8000-000000000004", modelId: "openai/gpt-6-astra", promptVersion: "pilot-nurture-follow-up-v1" };
const text = { subject: "A quick question about timing", body: "When would you like the new site to go live?" };
const withSuggestion: LeadView = {
  ...lead, draft: null, version: 3,
  suggestion: { ...request, state: "ready", ...text, finishedAt: stamp.at },
  history: [
    { kind: "assess", assessment },
    { kind: "suggest", suggestion: request },
    { kind: "suggested", suggestionId: request.id, at: stamp.at, outcome: "ready", ...text },
  ],
};
const render = (initial: LeadView, aiDraft?: boolean) => renderToStaticMarkup(createElement(LeadForms, { initial, aiDraft }));

// Server-rendered markup is what the browser holds before React takes over the page.
// A native submit from that markup must never place lead details in the URL.
describe("pilot forms before the page's scripts run", () => {
  it.each([
    ["new lead", () => createElement(NewLeadForm)],
    ["lead detail", () => createElement(LeadForms, { initial: lead })],
    ["lead detail with AI suggestions on", () => createElement(LeadForms, { initial: lead, aiDraft: true })],
    ["lead detail holding a suggestion", () => createElement(LeadForms, { initial: withSuggestion, aiDraft: true })],
  ])("%s: forms cannot build a query string and every control is inactive", (_name, element) => {
    const html = renderToStaticMarkup(element());
    const forms = html.match(/<form\b[^>]*>/g) ?? [];
    const buttons = html.match(/<button\b[^>]*>/g) ?? [];
    expect(forms.length).toBeGreaterThan(0);
    for (const form of forms) expect(form).toMatch(/\smethod="post"/);
    expect(buttons.length).toBeGreaterThan(0);
    for (const button of buttons) expect(button).toMatch(/\sdisabled=""/);
  });
});

describe("AI draft suggestions on the lead page", () => {
  it("offers a suggestion only when the server has them on and the lead is scored, and says what is sent", () => {
    expect(render(lead)).not.toContain("Suggest a draft with AI");
    expect(render(lead, false)).not.toContain("OpenAI");
    expect(render({ ...lead, assessment: null, draft: null }, true)).not.toContain("Suggest a draft with AI");
    const html = render(lead, true);
    expect(html).toContain("Suggest a draft with AI");
    expect(html).toContain("name, score and your reason to OpenAI. The contact email is not sent.");
  });

  it("puts a ready suggestion in the editable form, marked as not saved, with nothing to approve", () => {
    const html = render(withSuggestion, true);
    expect(html).toContain("Suggested by openai/gpt-6-astra. Edit it, then save it as a draft revision. It is not saved or sent until you do.");
    expect(html).toContain(`value="${text.subject}"`);
    expect(html).toMatch(new RegExp(`<textarea[^>]*name="body"[^>]*>${text.body.replace("?", "\\?")}</textarea>`));
    expect(html).not.toContain("Saved revision");
    expect(html).not.toContain("Approve saved draft");
  });

  it("keeps a saved draft and its review controls in view next to a newer suggestion", () => {
    const html = render({ ...withSuggestion, draft: lead.draft }, true);
    expect(html).toContain("Saved revision: Design inquiry");
    expect(html).toContain("Approve saved draft for manual follow-up");
    expect(html).toContain(`value="${text.subject}"`);
  });

  it("says plainly when the last suggestion failed or has no result, and leaves the form as it was", () => {
    const failed = render({ ...withSuggestion, draft: lead.draft, suggestion: { ...request, state: "failed", finishedAt: stamp.at } }, true);
    expect(failed).toContain("The last AI suggestion did not produce a usable draft.");
    expect(failed).toContain('value="Design inquiry"');
    expect(failed).not.toContain("Suggested by");
    const pending = render({ ...withSuggestion, suggestion: { ...request, state: "requested" } }, true);
    expect(pending).toContain("The last AI suggestion has no result yet.");
    expect(pending).toMatch(new RegExp(`<a href="/dashboard/operator-pilot/${lead.id}"[^>]*>Reload lead</a>`));
    expect(failed).not.toContain("Reload lead");
  });

  it("lists the request, the model and the result in the audit history, including a failure", () => {
    const html = render({
      ...withSuggestion,
      history: [...withSuggestion.history, { kind: "suggested", suggestionId: request.id, at: stamp.at, outcome: "failed" }],
    });
    expect(html).toContain("AI suggestion requested from openai/gpt-6-astra · github:101");
    expect(html).toContain(`Suggestion: ${request.id} · Prompt: pilot-nurture-follow-up-v1`);
    expect(html).toContain(`AI suggestion returned: ${text.subject} · Nurture teammate (AI)`);
    expect(html).toContain("AI suggestion returned no usable draft · Nurture teammate (AI)");
  });

  it("shows which suggestion a saved draft started from", () => {
    const draft = { ...lead.draft!, basedOn: request.id };
    const html = render({ ...lead, draft, history: [{ kind: "draft", draft }] });
    expect(html).toContain(`Started from AI suggestion: ${request.id}`);
  });
});
