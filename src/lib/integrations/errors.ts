import type { IntegrationId } from "./registry";

/**
 * What a failed call did to the outside world.
 *
 * - `not_performed`: the service refused or never received the request, so
 *   nothing happened there.
 * - `unknown`: the request may have been carried out (a write that timed out
 *   or came back 5xx). Never retry or report these as failed-clean.
 */
export type IntegrationOutcome = "not_performed" | "unknown";

export type IntegrationErrorDetails = {
  status?: number;
  outcome?: IntegrationOutcome;
  retryable?: boolean;
  /** Seconds the provider asked us to wait, from Retry-After. */
  retryAfterSeconds?: number;
  cause?: unknown;
};

/** Base class for every failure talking to an outside service. */
export class IntegrationError extends Error {
  readonly service: IntegrationId;
  readonly status?: number;
  readonly outcome: IntegrationOutcome;
  readonly retryable: boolean;
  readonly retryAfterSeconds?: number;

  constructor(
    service: IntegrationId,
    message: string,
    details: IntegrationErrorDetails = {},
  ) {
    super(
      message,
      details.cause === undefined ? undefined : { cause: details.cause },
    );
    this.name = "IntegrationError";
    this.service = service;
    this.status = details.status;
    this.outcome = details.outcome ?? "not_performed";
    this.retryable = details.retryable ?? false;
    this.retryAfterSeconds = details.retryAfterSeconds;
  }
}

/**
 * The service has no credentials in this environment. Requested operations
 * fail with this instead of pretending to succeed; nothing left AgencyOS.
 */
export class IntegrationNotConfiguredError extends IntegrationError {
  readonly label: string;
  readonly missing: readonly string[];

  constructor(service: IntegrationId, label: string, missing: readonly string[]) {
    super(
      service,
      `${label} is not connected. Set ${missing.join(", ")} in the server environment.`,
      { outcome: "not_performed", retryable: false },
    );
    this.name = "IntegrationNotConfiguredError";
    this.label = label;
    this.missing = missing;
  }
}

/** Finds the integration failure behind an error, following `cause`. */
export const findIntegrationError = (error: unknown): IntegrationError | null => {
  let current: unknown = error;
  for (let depth = 0; depth < 8 && current instanceof Error; depth += 1) {
    if (current instanceof IntegrationError) return current;
    current = current.cause;
  }
  return null;
};
