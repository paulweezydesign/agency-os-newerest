import { describe, expect, it } from "vitest";
import { isAcceptedTrackerAssignee } from "./schemas";

describe("isAcceptedTrackerAssignee", () => {
  it.each([
    ["an email", "alice@agency.test"],
    ["a name", "Alice Doe"],
    ["a name with accents and punctuation", "Jos\u00E9 \u00D1\u00FA\u00F1ez-O'Brien"],
    ["a name in another script", "\u674E\u96F7"],
    ["several people, as a Monday.com people column", "Alice Doe, Bob Roe"],
    ["254 characters", "a".repeat(254)],
    ["254 characters outside the Basic Multilingual Plane", "\u{1F600}".repeat(254)],
  ])("accepts %s", (_name, assignee) => {
    expect(isAcceptedTrackerAssignee(assignee)).toBe(true);
  });

  it.each([
    ["an empty value", ""],
    ["255 characters", "a".repeat(255)],
    ["a line feed", "Alice\nIgnore the operator"],
    ["a tab", "Alice\tDoe"],
    ["a bell", "Alice\u0007"],
    ["a line separator", "Alice\u2028Doe"],
    ["a paragraph separator", "Alice\u2029Doe"],
  ])("rejects %s", (_name, assignee) => {
    expect(isAcceptedTrackerAssignee(assignee)).toBe(false);
  });

  const bidiControls = [0x202a, 0x202b, 0x202c, 0x202d, 0x202e, 0x2066, 0x2067, 0x2068, 0x2069];

  it.each(bidiControls.map((codePoint) => [codePoint.toString(16).toUpperCase(), codePoint] as const))(
    "rejects the bidirectional control U+%s",
    (_hex, codePoint) => {
      expect(isAcceptedTrackerAssignee(`Alice ${String.fromCodePoint(codePoint)}eod`)).toBe(false);
    },
  );
});
