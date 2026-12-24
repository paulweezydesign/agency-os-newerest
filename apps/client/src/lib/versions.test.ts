import { describe, expect, it } from "vitest";

import { appendVersion, currentVersion, rollbackVersion, versionAsOf } from "@/lib/versions";
import type { VersionedItem } from "@/types";

const item = (): VersionedItem => ({
  id: "doc-1",
  title: "Runbook",
  kind: "document",
  versions: appendVersion(appendVersion([], "first", "First version", "pwdesignhtx", "2026-12-01"), "second", "Second version", "pwdesignhtx", "2026-12-10"),
});

describe("versioning", () => {
  it("appends a new version instead of editing in place", () => {
    const record = item();
    const next = appendVersion(record.versions, "third", "Third version");
    expect(next).toHaveLength(3);
    expect(currentVersion(next).content).toBe("third");
    expect(currentVersion(next).number).toBe(3);
    expect(record.versions).toHaveLength(2);
  });

  it("rolls back by copying an old version forward", () => {
    const rolled = rollbackVersion(item(), item().versions[1].id, "2026-12-24");
    expect(rolled.versions).toHaveLength(3);
    expect(currentVersion(rolled.versions).content).toBe("first");
    expect(currentVersion(rolled.versions).changeNote).toBe("Rolled back to version 1");
    expect(rolled.versions.map((v) => v.content)).toContain("second");
  });

  it("shows the item as it stood on a given date", () => {
    expect(versionAsOf(item().versions, "2026-12-05")?.content).toBe("first");
    expect(versionAsOf(item().versions, "2026-12-15")?.content).toBe("second");
    expect(versionAsOf(item().versions, "2026-11-01")).toBeNull();
  });

  it("rejects an unknown version", () => {
    expect(() => rollbackVersion(item(), "missing")).toThrow("Version not found");
  });
});
