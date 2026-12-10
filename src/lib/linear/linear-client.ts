import {
  IntegrationError,
  type IntegrationErrorDetails,
} from "@/lib/integrations/errors";
import type { LinearOutboundIssue } from "./map-task";

export type LinearIssue = LinearOutboundIssue & {
  id: string;
};

export type LinearClient = {
  /**
   * The id of the one active Linear user whose name, display name or email
   * is `name`, ignoring case, the way an assignee is matched outbound; null
   * when no user or several match.
   */
  findUserId: (name: string) => Promise<string | null>;
  createIssue: (input: LinearOutboundIssue) => Promise<LinearIssue>;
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
