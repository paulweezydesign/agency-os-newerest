import {
  IntegrationError,
  type IntegrationErrorDetails,
} from "@/lib/integrations/errors";

export type ResendEmail = {
  to: string;
  subject: string;
  body: string;
  clientId?: string;
  /**
   * Resend sends at most one email per key within 24 hours, so a repeated
   * request (a retry, a second approval) cannot send twice.
   */
  idempotencyKey?: string;
};

export type ResendClient = {
  sendEmail: (email: ResendEmail) => Promise<{ id: string }>;
};

export type ResendClientErrorDetails = IntegrationErrorDetails & {
  /** Resend's error `name`, for example `restricted_api_key`. */
  code?: string;
};

export class ResendClientError extends IntegrationError {
  readonly code?: string;

  constructor(message: string, details: ResendClientErrorDetails = {}) {
    super("resend", message, details);
    this.name = "ResendClientError";
    this.code = details.code;
  }
}
