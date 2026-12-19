import path from "node:path";
import { fileURLToPath } from "node:url";
import loadConfig from "next/dist/server/config";
import { PHASE_PRODUCTION_BUILD } from "next/constants";
import { describe, expect, it } from "vitest";
import { securityHeaderRules } from "./security-headers";

/**
 * `next build` reads next.config.ts with its own transpiler, not with vitest's,
 * so this loads it the same way. That loader resolves the relative import of
 * ./src/lib/http/security-headers against the working directory
 * (node_modules/next/dist/build/next-config-ts/require-hook.js). npm scripts,
 * vitest and Vercel all run from the project root, where it resolves.
 */
const PROJECT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");

describe("next.config.ts as next build loads it", () => {
  it("sends the security headers on every path", async () => {
    const config = await loadConfig(PHASE_PRODUCTION_BUILD, PROJECT_ROOT, { silent: true });

    expect(await config.headers?.()).toEqual(securityHeaderRules());
  });

  it("adds no Server Action origin and cannot build for development", async () => {
    const config = await loadConfig(PHASE_PRODUCTION_BUILD, PROJECT_ROOT, { silent: true });

    expect(config.experimental.serverActions).toBeUndefined();
    expect(config.experimental.allowDevelopmentBuild).toBeUndefined();
  });

  it("does not announce the framework in an X-Powered-By header", async () => {
    const config = await loadConfig(PHASE_PRODUCTION_BUILD, PROJECT_ROOT, { silent: true });

    expect(config.poweredByHeader).toBe(false);
  });

  it("keeps the module with the seed passwords out of every route's trace", async () => {
    const config = await loadConfig(PHASE_PRODUCTION_BUILD, PROJECT_ROOT, { silent: true });

    expect(config.outputFileTracingExcludes).toEqual({ "*": ["./src/lib/demo/demo-credentials.ts"] });
  });
});
