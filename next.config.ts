import type { NextConfig } from "next";
import { securityHeaderRules } from "./src/lib/http/security-headers";

const nextConfig: NextConfig = {
  headers: async () => securityHeaderRules(),
  // Next.js otherwise adds `X-Powered-By: Next.js` to every page it renders.
  poweredByHeader: false,
};

export default nextConfig;
