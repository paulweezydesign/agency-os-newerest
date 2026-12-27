import { describe, expect, it } from "vitest";
import { briefLines, renderStructuredBrief, type StructuredBrief } from "./schemas";

const brief: StructuredBrief = {
  objectives: ["Launch a usable client site"],
  deliverables: ["Responsive website"],
  constraints: ["Use the existing brand"],
  assumptions: ["Content arrives before launch"],
  risks: ["Booking integration is unconfirmed"],
  unansweredQuestions: ["Who approves the final copy?"],
};
const lines = (...items: string[]) => items.join(String.fromCharCode(10));

describe("structured brief contracts", () => {
  it("renders the six sections as the synchronized plain-text body", () => {
    const body = renderStructuredBrief(brief);
    expect(body).toContain(lines("Objectives", "- Launch a usable client site"));
    expect(body).toContain(lines("Unanswered questions", "- Who approves the final copy?"));
    expect(body.match(/Objectives|Deliverables|Constraints|Assumptions|Risks|Unanswered questions/g)).toHaveLength(6);
  });

  it("marks empty sections without losing them", () => {
    expect(renderStructuredBrief({ ...brief, risks: [] })).toContain(lines("Risks", "- None recorded."));
  });

  it("reads one trimmed item per editor line", () => {
    expect(briefLines(lines(" First ", "", "Second", "Third  "))).toEqual(["First", "Second", "Third"]);
  });
});
