import { randomUUID } from "node:crypto";
import {
  LinearIssueNotFoundError,
  type LinearClient,
  type LinearIssue,
} from "../linear-client";

/**
 * Test-only. Keeps issues in memory under UUID ids like Linear's, which the
 * mirror needs to treat a Task as linked, and records every call. An update
 * of a missing issue fails the way the adapter reports a deleted issue.
 * `users` maps a Linear user id to the names it is found by. Like the
 * adapter, a create or update asked to assign a name answers the user that
 * name matched, without a findUserId call. An issue whose status is set to
 * null is at a state AgencyOS does not map, such as canceled; like the
 * adapter, an update that sends no status keeps it and answers null. With
 * `versionAt`, every create and update stamps the issue with the next
 * version as its `updatedAt` and answers it, as Linear's mutations do. With
 * `assignsOnlyMatchedUsers`, like the adapter, a name no single user matches
 * leaves the issue's assignee as it is. Like the adapter, every answer names
 * the user the issue is assigned to (`assigneeId`): the one user the stored
 * name finds, or null.
 */
export const createUuidLinearClient = (
  users: Record<string, string[]> = {},
  { versionAt, assignsOnlyMatchedUsers = false }: { versionAt?: () => Date; assignsOnlyMatchedUsers?: boolean } = {},
) => {
  const issues = new Map<string, LinearIssue>();
  const calls: Array<{
    method: "findUserId" | "createIssue" | "updateIssue";
    id?: string;
  }> = [];

  const match = (name: string): string | null => {
    const wanted = name.trim().toLowerCase();
    const found = Object.entries(users).filter(([, names]) =>
      names.some((candidate) => candidate.toLowerCase() === wanted),
    );
    return found.length === 1 ? found[0]![0] : null;
  };
  const withMatch = (issue: LinearIssue, requested: string | null | undefined): LinearIssue => ({
    ...issue,
    assigneeId: issue.assignee === null ? null : match(issue.assignee),
    ...(typeof requested === "string" ? { matchedAssigneeId: match(requested) } : {}),
  });
  const stamped = (issue: LinearIssue): LinearIssue =>
    versionAt === undefined ? issue : { ...issue, updatedAt: versionAt() };
  const assigning = <T extends { assignee?: string | null }>(input: T, current: LinearIssue | undefined): T =>
    assignsOnlyMatchedUsers && typeof input.assignee === "string" && match(input.assignee) === null
      ? { ...input, assignee: current?.assignee ?? null }
      : input;

  const client: LinearClient = {
    findUserId: async (name) => {
      calls.push({ method: "findUserId" });
      return match(name);
    },
    createIssue: async (input) => {
      calls.push({ method: "createIssue" });
      const issue = stamped({ id: randomUUID(), ...assigning(input, undefined) });
      issues.set(issue.id, issue);
      return withMatch(issue, input.assignee);
    },
    updateIssue: async (id, input) => {
      calls.push({ method: "updateIssue", id });
      const current = issues.get(id);
      if (!current) throw new LinearIssueNotFoundError(`Linear has no issue with that id: ${id}`);
      const updated = stamped({ ...current, ...assigning(input, current), id });
      issues.set(id, updated);
      return withMatch(updated, input.assignee);
    },
  };

  return { client, issues, calls };
};
