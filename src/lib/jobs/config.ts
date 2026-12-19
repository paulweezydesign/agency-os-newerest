import type { EnvSource } from "@/lib/integrations/registry";

/**
 * The one-step job kickoff runs on Vercel Workflow, which is billed by use,
 * so it stays off until AGENCYOS_JOB_KICKOFF_ENABLED=true.
 */
export const jobKickoffEnabled = (env: EnvSource = process.env): boolean =>
  env.AGENCYOS_JOB_KICKOFF_ENABLED?.trim().toLowerCase() === "true";
