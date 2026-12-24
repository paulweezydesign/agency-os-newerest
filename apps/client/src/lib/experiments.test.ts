import { describe, expect, it } from "vitest";

import { averageScore, formatDelta, regressionLabels, scoreDelta } from "@/lib/experiments";
import type { Experiment } from "@/types";

const experiment = (scores: { label: string; value: number }[]): Experiment => ({
  id: "exp",
  datasetId: "ds",
  datasetName: "Set",
  datasetVersion: 1,
  target: "Chat agent",
  model: "gpt",
  startedAt: "2026-12-24",
  status: "Complete",
  done: 1,
  total: 1,
  pins: [],
  scores,
  baselineScore: 0.9,
  items: [
    { input: "q1", output: "a1", scores: [{ label: "Faithfulness", value: 0.8 }], reasons: [] },
    { input: "q2", output: "a2", scores: [{ label: "Faithfulness", value: 1 }], reasons: [] },
  ],
});

describe("experiment scoring", () => {
  it("averages a scorer across items", () => {
    expect(averageScore(experiment([]).items, "Faithfulness")).toBe(0.9);
    expect(averageScore(experiment([]).items, "Citation check")).toBeNull();
  });

  it("computes the delta against another run", () => {
    expect(scoreDelta(experiment([{ label: "Faithfulness", value: 0.95 }]).scores, experiment([{ label: "Faithfulness", value: 0.88 }]).scores, "Faithfulness")).toBeCloseTo(0.07);
    expect(scoreDelta([], experiment([]).scores, "Faithfulness")).toBeNull();
  });

  it("formats deltas for the comparison table", () => {
    expect(formatDelta(0.07)).toBe("+0.07");
    expect(formatDelta(-0.05)).toBe("-0.05");
    expect(formatDelta(null)).toBe("—");
  });

  it("flags scorers below the baseline", () => {
    expect(regressionLabels(experiment([{ label: "Faithfulness", value: 0.85 }, { label: "Citation check", value: 1 }]))).toEqual(["Faithfulness"]);
  });
});
