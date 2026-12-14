import { randomUUID } from "node:crypto";

/** The request's x-correlation-id, or a new one when it sent none. */
export const readCorrelationId = (headers?: Headers): string => {
  const fromHeader = headers?.get("x-correlation-id")?.trim();
  return fromHeader && fromHeader.length > 0 ? fromHeader : randomUUID();
};
