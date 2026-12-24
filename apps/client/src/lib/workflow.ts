import type { WorkflowConfig } from "@/types";

export type WorkflowErrors = Record<string, string>;

export const validateWorkflow = (config: WorkflowConfig): WorkflowErrors => {
  const errors: WorkflowErrors = {};
  if (config.passMark < 0 || config.passMark > 1) errors.passMark = "Pass mark must be between 0 and 1";
  if (!Number.isInteger(config.attemptLimit) || config.attemptLimit < 1)
    errors.attemptLimit = "Attempt limit must be at least 1";
  if (config.minSections > config.maxSections)
    errors.sections = "Minimum sections cannot be above maximum";
  if (config.minSections < 1) errors.sections = "At least one section is required";
  config.criteria.forEach((criterion) => {
    if (!criterion.weight || criterion.weight <= 0) errors[`weight-${criterion.id}`] = "Weight is required";
  });
  return errors;
};

export const budgetState = (spend: number, budget: number, threshold: number): "ok" | "warning" | "over" => {
  if (budget <= 0) return "ok";
  if (spend >= budget) return "over";
  return spend / budget >= threshold ? "warning" : "ok";
};
