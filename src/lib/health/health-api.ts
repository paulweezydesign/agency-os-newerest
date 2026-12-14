import { reportHealthFailure, type HealthCheck, type HealthStatus } from "./health-check";

export type HealthApiResult = {
  status: 200 | 503;
  body: { status: HealthStatus };
};

const answer = (status: HealthStatus): HealthApiResult => ({
  status: status === "ok" ? 200 : 503,
  body: { status },
});

/** The whole public answer: a status word and nothing else, whatever went wrong. */
export const handleHealthRequest = async (
  health: HealthCheck,
  report: (error: unknown) => void = reportHealthFailure,
): Promise<HealthApiResult> => {
  try {
    return answer(await health.status());
  } catch (error) {
    try {
      report(error);
    } catch {
      // A log write that fails must not turn the answer into a 500.
    }
    return answer("unavailable");
  }
};
