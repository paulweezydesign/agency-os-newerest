export type HealthStatus = "ok" | "unavailable";

/**
 * The health route is public, so nobody may use it to hammer the database.
 * Per function instance:
 * - an "ok" answer is reused for 5 seconds;
 * - an "unavailable" answer for 2 seconds, so recovery shows quickly;
 * - requests that arrive while a check runs share that one check;
 * - a check that has not answered within 2 seconds counts as unavailable.
 * So one instance starts at most one check every 2 seconds, whatever the traffic.
 */
export const OK_TTL_MS = 5_000;
export const UNAVAILABLE_TTL_MS = 2_000;
export const CHECK_TIMEOUT_MS = 2_000;

export class HealthCheckTimeoutError extends Error {
  override name = "HealthCheckTimeoutError";
}

// An identifier only: no dot, colon or slash, so a host or address cannot pass as a class name.
const CLASS_NAME = /^[A-Za-z_$][A-Za-z0-9_$]{0,59}$/;

/** The error's class and nothing else: a database error message can carry a host or connection string. */
export const describeHealthFailure = (error: unknown): string =>
  error instanceof Error && CLASS_NAME.test(error.name) ? error.name : "unknown error";

export const reportHealthFailure = (error: unknown): void => {
  console.error(`[health] database check failed: ${describeHealthFailure(error)}`);
};

const withTimeout = (check: () => Promise<unknown>): Promise<unknown> => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return new Promise<unknown>((resolve, reject) => {
    timer = setTimeout(() => reject(new HealthCheckTimeoutError()), CHECK_TIMEOUT_MS);
    // A check that settles after the timeout is ignored: the promise is already rejected.
    Promise.resolve().then(check).then(resolve, reject);
  }).finally(() => clearTimeout(timer));
};

export type HealthCheck = {
  status: () => Promise<HealthStatus>;
};

export const createHealthCheck = ({
  check,
  now = Date.now,
  report = reportHealthFailure,
}: {
  check: () => Promise<unknown>;
  now?: () => number;
  report?: (error: unknown) => void;
}): HealthCheck => {
  let remembered: { status: HealthStatus; at: number } | null = null;
  let running: Promise<HealthStatus> | null = null;

  const fresh = (): HealthStatus | null => {
    if (!remembered) {
      return null;
    }
    const age = now() - remembered.at;
    // A negative age means the clock was set back, so the answer's real age is unknown: check again.
    return age >= 0 && age < (remembered.status === "ok" ? OK_TTL_MS : UNAVAILABLE_TTL_MS)
      ? remembered.status
      : null;
  };

  const run = async (): Promise<HealthStatus> => {
    let status: HealthStatus = "ok";
    let failure: unknown;
    try {
      await withTimeout(check);
    } catch (error) {
      status = "unavailable";
      failure = error;
    }
    remembered = { status, at: now() };
    if (status === "unavailable") {
      report(failure);
    }
    return status;
  };

  return {
    status: () => {
      const status = fresh();
      if (status) {
        return Promise.resolve(status);
      }
      running ??= run().finally(() => {
        running = null;
      });
      return running;
    },
  };
};
