import { randomUUID } from "node:crypto";
import type { LinearClient, LinearIssue } from "../linear-client";

/**
 * Test-only. Keeps issues in memory under UUID ids like Linear's, which the
 * mirror needs to treat a Task as linked, and records every call.
 */
export const createUuidLinearClient = () => {
  const issues = new Map<string, LinearIssue>();
  const calls: Array<{ method: "createIssue" | "updateIssue"; id?: string }> = [];

  const client: LinearClient = {
    createIssue: async (input) => {
      calls.push({ method: "createIssue" });
      const issue: LinearIssue = { id: randomUUID(), ...input };
      issues.set(issue.id, issue);
      return issue;
    },
    updateIssue: async (id, input) => {
      calls.push({ method: "updateIssue", id });
      const current = issues.get(id);
      if (!current) throw new Error(`Linear issue not found: ${id}`);
      const updated: LinearIssue = { ...current, ...input, id };
      issues.set(id, updated);
      return updated;
    },
  };

  return { client, issues, calls };
};
