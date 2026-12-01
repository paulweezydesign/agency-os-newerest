import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));
import type { LeadView } from "@/lib/operator-pilot/pilot";
import { LeadForms, NewLeadForm } from "./pilot-forms";

const stamp = { actor: "github:101", at: "2026-11-29T03:00:00.000Z" };
const lead: LeadView = {
  id: "00000000-0000-4000-8000-000000000000", name: "Sonoran Outdoor Co.", email: "sonoran@example.test",
  created: stamp, updatedAt: stamp.at, version: 2,
  assessment: { ...stamp, score: 70, reason: "Confirm timeline", route: "onboard" },
  draft: { ...stamp, id: "00000000-0000-4000-8000-000000000002", subject: "Design inquiry", body: "When should we launch?" },
  decision: null, suggestion: null, history: [],
};

// Server-rendered markup is what the browser holds before React takes over the page.
// A native submit from that markup must never place lead details in the URL.
describe("pilot forms before the page's scripts run", () => {
  it.each([
    ["new lead", () => createElement(NewLeadForm)],
    ["lead detail", () => createElement(LeadForms, { initial: lead })],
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
