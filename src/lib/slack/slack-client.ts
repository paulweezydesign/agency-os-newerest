import {
  IntegrationError,
  type IntegrationErrorDetails,
} from "@/lib/integrations/errors";

export type SlackMessage = {
  channel: string;
  text: string;
  /**
   * Kept in the action log only. Slack accepts metadata only as
   * `{ event_type, event_payload }` and shows it to every app and member of
   * the workspace, so the HTTP adapter never sends it.
   */
  metadata?: Record<string, unknown>;
};

export type SlackClient = {
  postMessage: (message: SlackMessage) => Promise<{ ok: true; ts: string }>;
};

export type SlackClientErrorDetails = IntegrationErrorDetails & {
  /** Slack's machine-readable `error`, for example `channel_not_found`. */
  code?: string;
};

export class SlackClientError extends IntegrationError {
  readonly code?: string;

  constructor(message: string, details: SlackClientErrorDetails = {}) {
    super("slack", message, details);
    this.name = "SlackClientError";
    this.code = details.code;
  }
}
