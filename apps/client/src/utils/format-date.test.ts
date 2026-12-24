import { describe, expect, it } from "vitest";

import { formatDate } from "./format-date";

describe("formatDate", () => {
  it("formats an ISO string as a short date", () => {
    expect(formatDate("2026-12-19T15:00:00Z", "UTC")).toBe("Dec 19, 2026");
  });

  it("accepts a Date", () => {
    expect(formatDate(new Date("2026-01-02T00:00:00Z"), "UTC")).toBe("Jan 2, 2026");
  });
});
