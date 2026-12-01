export type PilotEnv = Record<string, string | undefined>;

export const pilotEnabled = (env: PilotEnv = process.env): boolean =>
  env.AGENCYOS_OPERATOR_PILOT === "true" &&
  env.VERCEL_ENV !== "production" && env.VERCEL_TARGET_ENV !== "production" &&
  env.AGENCYOS_DRY_RUN_WORKFLOW !== "true" &&
  (env.NODE_ENV !== "production" || env.VERCEL_ENV === "preview") &&
  (env.AGENCYOS_OPERATOR_PILOT_REAL_LEADS !== "true" ||
    (env.NODE_ENV === "production" && env.VERCEL_ENV === "preview" && env.AGENCYOS_ENABLE_DEMO_AUTH !== "true"));

/**
 * An AI draft suggestion sends a lead's name, score, route and assessment reason to
 * the model provider. This first version is for fictional leads only, so it is never
 * available alongside real leads.
 */
export const pilotDraftAssistEnabled = (env: PilotEnv = process.env): boolean =>
  pilotEnabled(env) &&
  env.AGENCYOS_OPERATOR_PILOT_AI_DRAFT === "true" &&
  env.AGENCYOS_OPERATOR_PILOT_REAL_LEADS !== "true";
