import {
  IntegrationError,
  type IntegrationErrorDetails,
} from "@/lib/integrations/errors";
import type { LinearIssueStatus, LinearOutboundIssue } from "./map-task";

export type LinearIssue = Omit<LinearOutboundIssue, "status"> & {
  id: string;
  /**
   * Null only from updateIssue when it was not given a status and the issue
   * is at a state AgencyOS does not map, such as canceled, backlog or triage:
   * the update left that state as it is.
   */
  status: LinearIssueStatus | null;
  /**
   * From createIssue and updateIssue when they were asked to assign a name:
   * the id of the one Linear user that name matched, as findUserId would
   * answer, or null when none or several did. Absent when no assignee was
   * requested or the assignee was cleared.
   */
  matchedAssigneeId?: string | null;
  /**
   * The id of the Linear user the answer shows the issue assigned to, null
   * for no one. Absent when the client cannot tell.
   */
  assigneeId?: string | null;
  /**
   * From createIssue and updateIssue when Linear carried out the mutation:
   * the issue's updatedAt from Linear's answer, "with its resulting values".
   * Absent when the answer has none in Linear's documented form, and when
   * updateIssue changed nothing and answered from its read.
   */
  updatedAt?: Date;
};

export type LinearClient = {
  /**
   * The id of the one active Linear user whose name, display name or email
   * is `name`, ignoring case, the way an assignee is matched outbound; null
   * when no user or several match.
   */
  findUserId: (name: string) => Promise<string | null>;
  /** Answers the issue with `matchedAssigneeId` when `input.assignee` is a name. */
  createIssue: (input: LinearOutboundIssue) => Promise<LinearIssue>;
  /**
   * Changes only the fields given; a status left out keeps the issue's state,
   * whatever its type. Fails with LinearIssueNotFoundError, having written
   * nothing, when the issue is in Linear's trash or gone. Answers the issue
   * with `matchedAssigneeId` when `input.assignee` is a name.
   */
  updateIssue: (
    id: string,
    input: Partial<LinearOutboundIssue>,
  ) => Promise<LinearIssue>;
};

export type LinearClientErrorDetails = IntegrationErrorDetails & {
  /** Linear's `extensions.code` of the first GraphQL error, for example `RATELIMITED`. */
  code?: string;
};

export class LinearClientError extends IntegrationError {
  readonly code?: string;

  constructor(message: string, details: LinearClientErrorDetails = {}) {
    super("linear", message, details);
    this.name = "LinearClientError";
    this.code = details.code;
  }
}

/**
 * The linked issue is gone from Linear: it is in the trash, or the issue
 * query no longer finds it. Nothing was changed in Linear.
 */
export class LinearIssueNotFoundError extends LinearClientError {
  constructor(message: string, details: LinearClientErrorDetails = {}) {
    super(message, { ...details, outcome: "not_performed" });
    this.name = "LinearIssueNotFoundError";
  }
}
