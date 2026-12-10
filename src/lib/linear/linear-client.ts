import {
  IntegrationError,
  type IntegrationErrorDetails,
} from "@/lib/integrations/errors";
import type { LinearOutboundIssue } from "./map-task";

export type LinearIssue = LinearOutboundIssue & {
  id: string;
};

export type LinearClient = {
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
