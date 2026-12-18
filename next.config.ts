import type { NextConfig } from "next";
import { withWorkflow } from "workflow/next";
import { securityHeaderRules } from "./src/lib/http/security-headers";

/**
 * The app's own settings, before Workflow wraps them. Tests read this; the
 * config as `next build` loads it is checked in
 * src/lib/http/next-config-loader.access.test.ts.
 */
export const appNextConfig: NextConfig = {
  headers: async () => securityHeaderRules(),
  // Next.js otherwise adds `X-Powered-By: Next.js` to every page it renders.
  poweredByHeader: false,
};

// Vercel Workflow compiles "use workflow" and "use step" functions and adds
// the routes that run them. The job kickoff is the only workflow, and it only
// starts when AGENCYOS_JOB_KICKOFF_ENABLED=true.
export default withWorkflow(appNextConfig);
