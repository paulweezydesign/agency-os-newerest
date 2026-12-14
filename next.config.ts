import type { NextConfig } from "next";
import { securityHeaderRules } from "./src/lib/http/security-headers";

const nextConfig: NextConfig = {
  headers: async () => securityHeaderRules(),
};

export default nextConfig;
