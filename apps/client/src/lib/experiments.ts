import type { Experiment, Score } from "@/types";

export const averageScore = (items: Experiment["items"], label: string): number | null => {
  const values = items
    .map((item) => item.scores.find((s) => s.label === label)?.value)
    .filter((v): v is number => typeof v === "number");
  if (!values.length) return null;
  return values.reduce((sum, v) => sum + v, 0) / values.length;
};

export const scoreDelta = (current: Score[], baseline: Score[], label: string): number | null => {
  const a = current.find((s) => s.label === label)?.value;
  const b = baseline.find((s) => s.label === label)?.value;
  if (a === undefined || b === undefined) return null;
  return a - b;
};

export const formatDelta = (delta: number | null): string => {
  if (delta === null) return "—";
  const sign = delta > 0 ? "+" : "";
  return `${sign}${delta.toFixed(2)}`;
};

export const regressionLabels = (experiment: Experiment): string[] =>
  experiment.scores.filter((s) => s.value < experiment.baselineScore).map((s) => s.label);
