/** A failure whose message AgencyOS wrote itself: no connection string, key or lead data. */
export class PilotFault extends Error {
  override name = "PilotFault";
}

// No dot, colon or slash in either, so a host name or an address cannot pass as a class name or a code.
const className = /^[A-Za-z_$][A-Za-z0-9_$]{0,59}$/;
const codeWord = /^[A-Za-z0-9_-]{1,60}$/;
const fact = (label: string, value: unknown) =>
  (typeof value === "number" && Number.isFinite(value)) || (typeof value === "string" && codeWord.test(value))
    ? ` ${label} ${value}` : "";

// A driver or provider error can carry a host, part of a connection string or request
// data in its message. Only its class name, code and HTTP status reach the log.
const describe = (cause: unknown): string => {
  const parts: string[] = [];
  let current = cause;
  for (let depth = 0; depth < 4 && current !== undefined && current !== null; depth++) {
    if (current instanceof PilotFault) {
      parts.push(`${current.name}: ${current.message}`);
    } else if (current instanceof Error) {
      const { code, statusCode } = current as { code?: unknown; statusCode?: unknown };
      parts.push(`${className.test(current.name) ? current.name : "Error"}${fact("code", code)}${fact("status", statusCode)}`);
    } else {
      parts.push(`non-error ${typeof current}`);
      break;
    }
    current = (current as { cause?: unknown }).cause;
  }
  return parts.join(" <- ") || "unknown";
};

/** One line in the server log for a pilot failure the operator only sees as a generic message. */
export const reportPilotFailure = (where: string, cause: unknown): void => {
  console.error(`[operator-pilot] ${where}: ${describe(cause)}`);
};
export type PilotReporter = typeof reportPilotFailure;
