// Kept free of other imports: the kickoff workflow imports this, and workflow
// code runs in a sandbox that only takes plain, deterministic modules.

/** What the workflow's approval hook receives when an operator decides. */
export type JobApprovalPayload = {
  decision: "approve" | "deny";
  decidedBy: string;
};

/**
 * The approval hook's token. It is built from the Job's id so the decision
 * route can find the hook; the route only resumes it after checking the
 * operator's session and the Job's tenant.
 */
export const jobApprovalToken = (jobId: string): string => `agencyos-job-approval:${jobId}`;
